import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import type { JsonObject } from "@omega/core";
import type {
  StudioRunStoreDeleteResult, StudioRunStoreItem, StudioRunStoreItems, StudioRunStoreNamespaces,
  StudioRunStorePut, StudioRunStorePutResult, StudioRunStoreSearch, StudioStoreItem
} from "@omega/studio-protocol";

/** The three read-only Store operations a run exposes when its entry is a LangGraph bridge entry. */
export interface StoreReads {
  readonly namespaces: () => Promise<StudioRunStoreNamespaces>;
  readonly search: (search: StudioRunStoreSearch) => Promise<StudioRunStoreItems>;
  readonly item: (namespace: readonly string[], key: string) => Promise<StudioRunStoreItem>;
}

/** Optional Store write operations (put and delete) for a LangGraph bridge entry. */
export interface StoreWrites {
  readonly put: (item: StudioRunStorePut) => Promise<StudioRunStorePutResult>;
  readonly remove: (namespace: readonly string[], key: string) => Promise<StudioRunStoreDeleteResult>;
}

type Loaded<T> = { readonly scope: string; readonly value?: T; readonly error?: string };
type EditorState = { readonly mode: "create" | "edit"; readonly namespace: string; readonly key: string; readonly value: string };
const FAILED = "Store unavailable. Reopen Memory to try again.";
const WRITE_FAILED = "Could not reach Studio to update the Store.";

/** The form's search, or the one line that says what to fix. */
export function storeSearchOf(prefix: string, filter: string, limit: string, query = ""): StudioRunStoreSearch | string {
  const parts = prefix.trim() === "" ? [] : prefix.trim().split(".");
  if (parts.some((part) => part === "")) return "Namespace parts are separated by single dots.";
  if (parts.length > 16) return "Use at most 16 namespace parts.";
  if (!parts.every(storePart)) return "Each namespace part is 1–128 characters, without tabs, newlines or other control characters.";
  let parsed: unknown;
  if (filter.trim() !== "") {
    try { parsed = JSON.parse(filter) as unknown; } catch { return "Filter must be a JSON object."; }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "Filter must be a JSON object.";
    if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > MAX_FILTER_BYTES) return "Filter must be at most 64 KiB.";
  }
  const trimmedQuery = query.trim();
  if (trimmedQuery !== "" && new TextEncoder().encode(trimmedQuery).byteLength > MAX_QUERY_BYTES) return "Query must be at most 2048 bytes.";
  if (!/^[0-9]{1,3}$/.test(limit.trim()) || Number(limit) < 1 || Number(limit) > 100) return "Limit must be a whole number from 1 to 100.";
  return {
    ...(parts.length === 0 ? {} : { namespacePrefix: parts }),
    ...(parsed === undefined ? {} : { filter: parsed as JsonObject }),
    ...(trimmedQuery === "" ? {} : { query: trimmedQuery }),
    limit: Number(limit)
  };
}

/** Validate a Store put form submission, returning the request or the one line that says what to fix. */
export function storePutOf(namespaceText: string, key: string, valueText: string): StudioRunStorePut | string {
  const parts = namespaceText.trim() === "" ? [] : namespaceText.trim().split(".");
  if (parts.length === 0) return "Namespace is required (dot-separated parts, e.g. users.u1).";
  if (parts.some((part) => part === "")) return "Namespace parts are separated by single dots.";
  if (parts.length > 16) return "Use at most 16 namespace parts.";
  if (!parts.every(storePart)) return "Each namespace part is 1–128 characters, without tabs, newlines or other control characters.";
  if ([...key].length > MAX_KEY) return "Key must be at most 1024 characters.";
  let parsed: unknown;
  try { parsed = JSON.parse(valueText) as unknown; } catch { return "Value must be a JSON object."; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "Value must be a JSON object.";
  return { namespace: parts, key, value: parsed as JsonObject };
}

// The bridge's own request bounds (studio-adapter-bridge protocol.ts), checked here so the form names what to fix.
const MAX_FILTER_BYTES = 64 * 1024;
const MAX_QUERY_BYTES = 2048;
const MAX_KEY = 1024;
const storePart = (part: string) => [...part].length <= 128 && !/[\p{C}\p{Z}]/u.test(part.replaceAll(" ", ""));

const NAMESPACE_CAP = 100;
const focusId = (id: string) => document.getElementById(id)?.focus();
// Focus targets are named from the browser's own useId scope, so two Store browsers on one page never share an id.
const storeIds = (scope: string) => ({
  heading: `${scope}store-item-heading`, prefix: `${scope}store-prefix`, view: (index: number) => `${scope}store-view-${String(index)}`
});

const json = (value: JsonObject) => JSON.stringify(value, null, 2);

/** The one line a read says about itself (shown in the page's single status region), or "" when it has nothing to say. */
function itemLine(loaded: Loaded<StudioRunStoreItem>): string {
  const value = loaded.value;
  if (loaded.error !== undefined) return loaded.error;
  if (value === undefined) return "Reading the item…";
  if (!value.available) return value.reason;
  return value.item === null ? "This item is no longer in the Store." : "";
}

function resultsLine(loaded: Loaded<StudioRunStoreItems>): string {
  const value = loaded.value;
  if (loaded.error !== undefined) return loaded.error;
  if (value === undefined) return "Searching the Store…";
  if (!value.available) return value.reason;
  return value.items.length === 1 ? "1 item" : `${String(value.items.length)} items`;
}

function StoreItemDetail({ loaded, back, headingId, onEdit, onDelete, busy }: {
  readonly loaded: Loaded<StudioRunStoreItem>;
  readonly back: () => void;
  readonly headingId: string;
  readonly onEdit?: (item: StudioStoreItem) => void;
  readonly onDelete?: (item: StudioStoreItem) => void;
  readonly busy: boolean;
}): ReactElement {
  const value = loaded.value;
  const item = value?.available === true ? value.item : undefined;
  return <section className="memory-detail" aria-label="Store item">
    <header className="memory-detail-head"><h3 id={headingId} tabIndex={-1}>Store item</h3></header>
    {item === null || item === undefined ? null
      : <><dl className="receipt-chain"><dt>Namespace</dt><dd>{item.namespace.join(".")}</dd><dt>Key</dt><dd>{item.key}</dd></dl>
        <h4>Value</h4><pre className="memory-content">{json(item.value)}</pre>
        {onEdit !== undefined && <button type="button" disabled={busy} onClick={() => onEdit(item)}>Edit item</button>}
        {onDelete !== undefined && <button type="button" disabled={busy} onClick={() => onDelete(item)}>Delete item</button>}</>}
    <button type="button" onClick={back}>Back to results</button>
  </section>;
}

function StoreResults({ loaded, open, viewId }: {
  readonly loaded: Loaded<StudioRunStoreItems>; readonly open: (item: StudioStoreItem, index: number) => void; readonly viewId: (index: number) => string;
}): ReactElement | null {
  const value = loaded.value;
  if (loaded.error !== undefined || value === undefined || !value.available) return null;
  return <>
    {value.items.length === 0 ? <p>No items match.</p> : <ul className="receipts">{value.items.map((item, index) =>
      <li className="receipt" key={`${item.namespace.join(".")}\u0000${item.key}`}>
        <p className="receipt-who" style={{ overflowWrap: "anywhere" }}>{item.namespace.join(".")}</p>
        <p style={{ overflowWrap: "anywhere" }}>{item.key}</p>
        <pre className="memory-content">{json(item.value)}</pre>
        {[...item.key].length > MAX_KEY
          ? <p className="quiet">This key is longer than 1024 characters, so the item cannot be opened on its own.</p>
          : <button type="button" id={viewId(index)} className="link-button memory-open" onClick={() => open(item, index)}>View item</button>}
      </li>)}</ul>}
  </>;
}

/** A LangGraph entry's Store: its namespaces, item search (filter and semantic query), and optional item put/delete writes. */
export function StoreBrowser({ scope, reads, writes }: { readonly scope: string; readonly reads: StoreReads; readonly writes?: StoreWrites }): ReactElement {
  const latest = useRef(reads); latest.current = reads;
  const latestWrites = useRef(writes); latestWrites.current = writes;
  const live = useRef(scope); live.current = scope;
  const ids = storeIds(useId());
  const [namespaces, setNamespaces] = useState<Loaded<StudioRunStoreNamespaces>>();
  const [prefix, setPrefix] = useState(""), [filter, setFilter] = useState(""), [query, setQuery] = useState(""), [limit, setLimit] = useState("20");
  const [problem, setProblem] = useState<string>();
  const [results, setResults] = useState<Loaded<StudioRunStoreItems>>();
  const [detail, setDetail] = useState<Loaded<StudioRunStoreItem>>();
  const [editor, setEditor] = useState<EditorState>();
  const [busy, setBusy] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const asked = useRef(0);
  useEffect(() => {
    let active = true;
    void latest.current.namespaces().then((value) => { if (active) setNamespaces({ scope, value }); }, () => { if (active) setNamespaces({ scope, error: FAILED }); });
    return () => { active = false; };
  }, [scope, refreshTick]);
  const search = (nextPrefix: string) => {
    const request = storeSearchOf(nextPrefix, filter, limit, query);
    if (typeof request === "string") { setProblem(request); return; }
    setProblem(undefined); setDetail(undefined);
    const ticket = ++asked.current, at = scope;
    const settle = (loaded: Loaded<StudioRunStoreItems>) => { if (ticket === asked.current && live.current === at) setResults(loaded); };
    setResults({ scope: at });
    void latest.current.search(request).then((value) => settle({ scope: at, value }), () => settle({ scope: at, error: FAILED }));
  };
  const open = (item: StudioStoreItem, index: number) => {
    const ticket = ++asked.current, at = scope;
    openedFrom.current = ids.view(index);
    // An earlier form problem is about the search, not this item: the item's own line takes the status region.
    setProblem(undefined);
    const settle = (loaded: Loaded<StudioRunStoreItem>) => { if (ticket === asked.current && live.current === at) setDetail(loaded); };
    setDetail({ scope: at });
    void latest.current.item(item.namespace, item.key).then((value) => settle({ scope: at, value }), () => settle({ scope: at, error: FAILED }));
  };
  const saveEditor = () => {
    if (editor === undefined || latestWrites.current === undefined || busy) return;
    const request = storePutOf(editor.namespace, editor.key, editor.value);
    if (typeof request === "string") { setProblem(request); return; }
    const at = scope;
    setBusy(true); setProblem(undefined);
    void latestWrites.current.put(request).then((outcome) => {
      if (live.current !== at) return;
      setBusy(false);
      if (!outcome.available) { setProblem(outcome.reason); return; }
      setEditor(undefined);
      setRefreshTick((tick) => tick + 1);
      if (detail?.scope === at) {
        setDetail({ scope: at, value: { available: true, item: outcome.item } });
      }
      setProblem("Saved item.");
    }, () => {
      if (live.current !== at) return;
      setBusy(false);
      setProblem(WRITE_FAILED);
    });
  };
  const removeItem = (target: StudioStoreItem) => {
    if (latestWrites.current === undefined || busy) return;
    const at = scope;
    setBusy(true); setProblem(undefined);
    void latestWrites.current.remove(target.namespace, target.key).then((outcome) => {
      if (live.current !== at) return;
      setBusy(false);
      if (!outcome.available) { setProblem(outcome.reason); return; }
      setDetail(undefined);
      setEditor(undefined);
      setRefreshTick((tick) => tick + 1);
      setResults((prev) => prev?.scope === at && prev.value?.available
        ? { scope: at, value: { ...prev.value, items: prev.value.items.filter((entry) => entry.key !== target.key || entry.namespace.join(".") !== target.namespace.join(".")) } }
        : prev);
      setProblem(outcome.deleted ? "Deleted item." : "This item is no longer in the Store.");
    }, () => {
      if (live.current !== at) return;
      setBusy(false);
      setProblem(WRITE_FAILED);
    });
  };
  const listed = namespaces?.scope === scope ? namespaces : undefined;
  const shown = results?.scope === scope ? results : undefined;
  const item = detail?.scope === scope ? detail : undefined;
  const itemOpen = item !== undefined;
  // Opening an item moves focus to its heading; Back or Escape returns it to that item's View item button (the prefix field if that is gone).
  const openedFrom = useRef<string>(), returning = useRef(false);
  const leave = () => { asked.current++; returning.current = true; setDetail(undefined); };
  useEffect(() => {
    if (itemOpen) { focusId(ids.heading); return; }
    if (!returning.current) return;
    returning.current = false;
    if (document.getElementById(openedFrom.current ?? "") !== null) focusId(openedFrom.current!); else focusId(ids.prefix);
  }, [itemOpen]);
  useEffect(() => {
    if (!itemOpen) return;
    const onKey = (event: KeyboardEvent) => {
      // A modal over the drawer owns the keys; otherwise Escape leaves the item, not the whole drawer (as Memory does).
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault(); event.stopPropagation(); leave();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [itemOpen]);
  const startCreate = () => {
    setProblem(undefined);
    setEditor({ mode: "create", namespace: prefix, key: "", value: "{}" });
  };
  const startEdit = (target: StudioStoreItem) => {
    setProblem(undefined);
    setEditor({ mode: "edit", namespace: target.namespace.join("."), key: target.key, value: json(target.value) });
  };
  return <section className="memory-store" aria-label="LangGraph Store">
    <h3>LangGraph Store</h3>
    <p className="receipt-who">{writes === undefined
      ? "Read-only. The entry's Store as it is now, read through its bridge."
      : "The entry's Store as it is now, through its bridge."}</p>
    {listed === undefined ? <p>Reading the Store…</p> : listed.error !== undefined ? <p role="status">{listed.error}</p>
      : listed.value !== undefined && !listed.value.available ? <p role="status">{listed.value.reason}</p>
        : <>
          <h4>Namespaces</h4>
          {listed.value === undefined || listed.value.namespaces.length === 0 ? <p>No namespaces in this Store yet.</p> :
            <ul className="memory-store-namespaces">{listed.value.namespaces.map((namespace) => {
              const label = namespace.join(".");
              return <li key={label}><button type="button" className="link-button" onClick={() => { setPrefix(label); search(label); }}>{label}</button></li>;
            })}</ul>}
          {listed.value !== undefined && listed.value.namespaces.length >= NAMESPACE_CAP
            && <p className="receipt-who">Showing up to 100 namespaces. Type a namespace prefix to search others.</p>}
          {writes !== undefined && editor === undefined && <p><button type="button" disabled={busy} onClick={startCreate}>Add item</button></p>}
          {writes !== undefined && editor !== undefined && <form className="memory-controls" aria-label={editor.mode === "create" ? "Add Store item" : "Edit Store item"}
            onSubmit={(event) => { event.preventDefault(); saveEditor(); }}>
            <label>Item namespace<input aria-label="Item namespace" className="filter" value={editor.namespace} placeholder="users.u1"
              onChange={(event) => setEditor({ ...editor, namespace: event.target.value })} /></label>
            <label>Item key<input aria-label="Item key" className="filter" value={editor.key} placeholder="prefs"
              onChange={(event) => setEditor({ ...editor, key: event.target.value })} /></label>
            <label>Item value (JSON)<textarea aria-label="Item value (JSON)" className="filter" value={editor.value}
              onChange={(event) => setEditor({ ...editor, value: event.target.value })} /></label>
            <button type="submit" disabled={busy} onClick={(event?: { preventDefault(): void }) => { event?.preventDefault(); saveEditor(); }}>Save item</button>
            <button type="button" disabled={busy} onClick={() => { setEditor(undefined); setProblem(undefined); }}>Cancel</button>
          </form>}
          <form className="memory-controls" aria-label="Search the Store" onSubmit={(event) => { event.preventDefault(); search(prefix); }}>
            <label>Namespace prefix<input id={ids.prefix} aria-label="Namespace prefix" className="filter" value={prefix} placeholder="users.u1"
              onChange={(event) => setPrefix(event.target.value)} /></label>
            <label>Filter (JSON)<input aria-label="Filter (JSON)" className="filter" value={filter} placeholder='{"theme": "dark"}'
              onChange={(event) => setFilter(event.target.value)} /></label>
            <label>Query<input aria-label="Query" className="filter" value={query} placeholder="semantic search"
              onChange={(event) => setQuery(event.target.value)} /></label>
            <label>Limit<input aria-label="Limit" className="filter" type="number" min={1} max={100} value={limit}
              onChange={(event) => setLimit(event.target.value)} /></label>
            {/* Enter in a field clicks this default button; preventing the submit keeps it to one search. */}
            <button type="submit" onClick={(event?: { preventDefault(): void }) => { event?.preventDefault(); search(prefix); }}>Search</button>
          </form>
          <p className="receipt-who" role="status">{item !== undefined && itemLine(item) !== "" ? itemLine(item) : problem ?? (item !== undefined ? "" : shown !== undefined ? resultsLine(shown) : "")}</p>
          {item !== undefined ? <StoreItemDetail loaded={item} back={leave} headingId={ids.heading}
            {...(writes !== undefined ? { onEdit: startEdit, onDelete: removeItem } : {})} busy={busy} />
            : shown !== undefined && <StoreResults loaded={shown} open={open} viewId={ids.view} />}
        </>}
  </section>;
}
