/**
 * `omega gaia fetch`: builds an `omega gaia run` tasks file from the GAIA validation split on Hugging Face.
 *
 * GAIA is a gated dataset. The user accepts its terms with their own Hugging Face account and supplies their
 * own access token in `HF_TOKEN`; Omega ships no dataset content, answers or tokens. When the dataset request is
 * refused for lack of access, the fetch throws {@link GaiaDatasetAccessError} naming that prerequisite instead of
 * surfacing a raw HTTP 401.
 */

export const GAIA_DATASET_ID = "gaia-benchmark/GAIA";
export const GAIA_DATASET_PAGE = `https://huggingface.co/datasets/${GAIA_DATASET_ID}`;
export const GAIA_DATASET_CONFIG = "2023_all";
/** Only the validation split publishes its gold answers; the test split's are private. */
export const GAIA_DATASET_SPLIT = "validation";
export const GAIA_TOKEN_ENV = "HF_TOKEN";
export const GAIA_ACCESS_DOCS_URL = "https://docs.futureagi.com/docs/omega/reference/cli/gaia#dataset-access";
const ROWS_ENDPOINT = "https://datasets-server.huggingface.co/rows";
const PAGE_SIZE = 100;

export class GaiaDatasetAccessError extends Error {
  override readonly name = "GaiaDatasetAccessError";
  readonly code = "gaia_dataset_access_refused";
  readonly reason: "missing-token" | "refused";
  readonly status: number | undefined;
  constructor(reason: "missing-token" | "refused", status?: number) {
    super(gaiaAccessMessage(reason, status));
    this.reason = reason;
    this.status = status;
  }
}

function gaiaAccessMessage(reason: "missing-token" | "refused", status?: number): string {
  const head = reason === "missing-token"
    ? `GAIA dataset access needs a Hugging Face token: ${GAIA_TOKEN_ENV} is not set.`
    : `GAIA dataset access refused${status !== undefined ? ` (HTTP ${status})` : ""}: your Hugging Face token has no access to the gated dataset ${GAIA_DATASET_ID}.`;
  return [
    head,
    `GAIA is gated: sign in to Hugging Face, accept the dataset terms at ${GAIA_DATASET_PAGE},`,
    `create an access token with read access, and export it as ${GAIA_TOKEN_ENV} (or put it in the --env file).`,
    `See ${GAIA_ACCESS_DOCS_URL}`
  ].join("\n");
}

export interface GaiaFetchedTask {
  readonly id: string;
  readonly question: string;
  readonly gold: string;
  readonly level?: number;
}

export interface FetchGaiaTasksOptions {
  readonly token: string | undefined;
  /** Stop after this many runnable tasks. */
  readonly max?: number;
  /** Test seam; defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
}

export interface FetchGaiaTasksResult {
  readonly tasks: GaiaFetchedTask[];
  /** Rows left out because the question needs an attached file, which `omega gaia run` does not pass to the solver. */
  readonly skippedWithAttachment: number;
  readonly totalRows: number;
}

/** Whether a datasets-server refusal means "this token cannot read the gated dataset". */
export function isGaiaAccessRefusal(status: number, body: string): boolean {
  if (status === 401 || status === 403) return true;
  // The datasets server answers 404 for a gated dataset the token cannot see.
  return status === 404 && /gated|not accessible|private|credentials|authenticat/i.test(body);
}

export async function fetchGaiaValidationTasks(options: FetchGaiaTasksOptions): Promise<FetchGaiaTasksResult> {
  const token = options.token?.trim();
  if (token === undefined || token.length === 0) {
    throw new GaiaDatasetAccessError("missing-token");
  }
  const fetchFn = options.fetchFn ?? fetch;
  const tasks: GaiaFetchedTask[] = [];
  let skippedWithAttachment = 0;
  let totalRows = 0;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const url = new URL(ROWS_ENDPOINT);
    url.searchParams.set("dataset", GAIA_DATASET_ID);
    url.searchParams.set("config", GAIA_DATASET_CONFIG);
    url.searchParams.set("split", GAIA_DATASET_SPLIT);
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("length", String(PAGE_SIZE));
    const response = await fetchFn(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      if (isGaiaAccessRefusal(response.status, body)) {
        throw new GaiaDatasetAccessError("refused", response.status);
      }
      throw new Error(`GAIA dataset request failed with HTTP ${response.status}`);
    }
    const page = (await response.json()) as { rows?: Array<{ row?: Record<string, unknown> }>; num_rows_total?: number };
    const rows = Array.isArray(page.rows) ? page.rows : [];
    totalRows = typeof page.num_rows_total === "number" ? page.num_rows_total : totalRows + rows.length;
    for (const entry of rows) {
      const row = entry.row ?? {};
      if (typeof row.file_name === "string" && row.file_name.length > 0) {
        skippedWithAttachment += 1;
        continue;
      }
      const id = row.task_id;
      const question = row.Question;
      const gold = row["Final answer"];
      if (typeof id !== "string" || typeof question !== "string" || typeof gold !== "string") continue;
      const level = Number(row.Level);
      tasks.push({ id, question, gold, ...(Number.isInteger(level) ? { level } : {}) });
      if (options.max !== undefined && tasks.length >= options.max) {
        return { tasks, skippedWithAttachment, totalRows };
      }
    }
    if (rows.length < PAGE_SIZE || offset + rows.length >= totalRows) {
      return { tasks, skippedWithAttachment, totalRows };
    }
  }
}
