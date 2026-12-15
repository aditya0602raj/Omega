# Memory journey demo driver

`drive.mjs` plays an end-to-end 8-step memory journey through `omega chat` in its default terminal UI. It types each line into a real pseudo-terminal, waits for each reply, draws a caption per step on a reserved bottom row, and records the screen as an asciicast v2 file alongside `journey.json`, a value-free per-step log. The driver exits non-zero when a step fails.

It runs the CLI built by this checkout, the repository's PTY helper (`packages/cli/scripts/tui-e2e/pty_bridge.py`), and `@xterm/headless` to read the screen. Python 3 and a built checkout are the only prerequisites: run `pnpm install --frozen-lockfile && pnpm build` first.

## Keyless local run (recommended)

```sh
node examples/demos/memory-journey/drive.mjs --scripted \
  --cast .omega/demo/memory-journey.cast --log .omega/demo/journey.json
```

`--scripted` starts `lib/scripted-model.mjs`, a loopback OpenAI-compatible endpoint, and runs `omega chat --backend gateway` against it. It scripts the tool calls (`remember`, `file_read`) and internal calls (memory selection, `/compact` summary), building each answer from the recalled memory and transcript so recall steps pass only when the right record was recalled.

Validate any generated cast with:

```sh
node examples/demos/memory-journey/check-cast.mjs .omega/demo/memory-journey.cast
```

## Live run with any OpenAI-compatible endpoint

Point `OMEGA_MODEL_BASE_URL` (and `OMEGA_MODEL_API_KEY` if required) at any OpenAI-compatible model endpoint and pass `--model <id>`:

```sh
export OMEGA_MODEL_BASE_URL="https://openrouter.ai/api/v1"
export OMEGA_MODEL_API_KEY="<your-key>"
node examples/demos/memory-journey/drive.mjs --model anthropic/claude-sonnet-4.6 \
  --cast .omega/demo/memory-journey.cast --log .omega/demo/journey.json
```

The driver reads the endpoint from `OMEGA_MODEL_BASE_URL` (or `OMEGA_MODEL_RELAY_URL`) and the key from `OMEGA_MODEL_API_KEY` (never printing either value to stdout, the cast, or `journey.json`).

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--scripted` | off | Use the loopback scripted model with no API key. |
| `--model <id>` | `OMEGA_DEMO_MODEL` | Model id for a live run. |
| `--cast <file>` | `.omega/demo/memory-journey.cast` | Output asciicast v2 recording. |
| `--log <file>` | `.omega/demo/journey.json` | Value-free JSON step log. |
| `--cols <n>`, `--rows <n>` | 110, 34 | Chat terminal dimensions (the cast adds one caption row). |
| `--typing <x>` | 1 | Typing delay multiplier (`0.2` fast, `1.5` slow). |
| `--strict` | off | Exit non-zero if any step reports a spec gap. |
| `--last-step <n>` | 8 | Stop after step `n` and show the closing caption. |
| `--keep`, `--debug` | off | Retain the temporary workspace directory (and turn logs under `--scripted`). |

## What the driver exercises

Everything runs in an isolated temporary directory (with separate `HOME`, `OMEGA_HOME`, and brain directories) that is cleaned up automatically unless `--keep` is passed:

1. **Sealed workspace memory:** User shares facts; the chat memory store (`.omega/chat-memory.json`) persists them sealed with a 32-byte `0600` keyfile.
2. **Secret-safe document ingestion:** Agent reads a sample `handbook.md` containing a synthetic credential generated at runtime; chat redacts the credential before storage and verifies zero records store it.
3. **Fact updates & abstention:** User updates a prior fact ("I moved to Porto"); recall returns the updated fact and abstains on unknown queries.
4. **Memory blocks:** Exercises `omega memory block create`, `block update`, `block list`, and `/context`.
5. **Compaction & resume:** Exercises `/compact`, `/quit`, session resume, and `/history`.
6. **Project isolation:** New conversation recaps stored facts while a separate project (`--project lee`) sees none of them.
7. **Erasure & verification receipts:** Runs `erase-user.mjs` using the SDK erasure recipe, verifies receipts, restarts chat, and confirms erased facts are no longer returned.
8. **Summary caption:** Displays per-step pass/gap/fail summary.

## Files

- `drive.mjs`: end-to-end PTY driver.
- `erase-user.mjs`: SDK erasure and receipt verification helper for step 7.
- `check-cast.mjs`: validates asciicast v2 headers, event ordering, and replay integrity.
- `lib/terminal.mjs`: PTY bridge, headless terminal buffer, caption row, and asciicast writer.
- `lib/scripted-model.mjs`: keyless loopback OpenAI-compatible server for `--scripted`.
- `lib/journey-log.mjs`: structured `journey.json` writer.
