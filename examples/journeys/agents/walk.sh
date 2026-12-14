#!/usr/bin/env bash
# The agents journey, as a brand-new user walks it: make the CLI tarball with `pnpm pack:cli` (one command: build,
# bundle, npm pack), install it with one `npm install -g --prefix` into a fresh prefix and HOME, serve one agent with
# `omega serve`, open the printed Studio URL in headless Chromium and send a message, deploy the agent to local
# Docker (managed, the default), call it with the line the deploy prints, read `omega deploy status`, stop and start it, then remove it.
# The agent's model is a scripted fake (fake-model.mjs, an Ollama stand-in on this machine): no provider is called.
#
#   examples/journeys/agents/walk.sh [--no-build] [--keep-going] [--work <empty dir>]
#
# Needs Node 22.18 or later, pnpm 10.12.1, Docker on Linux (the fake model listens on the docker0 bridge gateway; no
# privileged container, no host network), and Playwright with
# Chromium (from the workspace after `pnpm install`; OMEGA_WALK_PLAYWRIGHT names another index.mjs).
# Exit 0 when every step passed. --keep-going records a failed step and walks on (exit 1 at the end).
# The transcript is <work>/transcript.txt; screenshots are <work>/shots/*.png. See README.md beside this file.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
build=1 keep_going=0 work=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) build=0 ;;
    --keep-going) keep_going=1 ;;
    --work) work="$2"; shift ;;
    *) echo "walk.sh: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$work" ]; then mkdir -p "$repo/.omega/journeys"; work="$(mktemp -d "$repo/.omega/journeys/agents-XXXXXX")"; fi
mkdir -p "$work/shots" "$work/logs"
work="$(cd "$work" && pwd)"
case "$work" in *[!A-Za-z0-9._/-]*) echo "walk.sh: give --work a path of letters, digits, '.', '_', '-' and '/' only" >&2; exit 2 ;; esac
# A Studio deploy goes to a control plane when these are set; the walk deploys to local Docker only.
unset OMEGA_STUDIO_DEPLOY_CONTROL_PLANE OMEGA_CONTROL_PLANE_TOKEN
transcript="$work/transcript.txt"
: > "$transcript"
failed=0
pids=()
name="walk-$$"
# The CLI deploys build their runtime into a tag of their own, so an omega-serve-runtime:local on this host is left alone.
runtime="omega-journey-runtime:walk-$$"
default_runtime="omega-serve-runtime:local"

say() { printf '%s\n' "$*" | tee -a "$transcript"; }
# One check: its own exit code, not a pipe's. A failure stops the walk unless --keep-going.
check() {
  local label="$1"; shift
  # No command at all is a failed step, not a pass.
  if [ "$#" -gt 0 ] && "$@"; then say "CHECK ok    $label"; return 0; fi
  say "CHECK FAIL  $label"
  failed=1
  if [ "$keep_going" = 0 ]; then finish; fi
  return 1
}
show() { say "--- $1"; cat "$2" >> "$transcript"; cat "$2"; }
# Runs a line a command printed, as printed, after an optional prelude (cd, exports); its output goes to <out>. A line the walk
# did not find (empty) fails: `bash -c ""` exits 0, so an extraction that matched nothing would otherwise pass.
run_printed() {
  local line="$1" out="$2" prelude="${3:-}"
  if [ -z "${line//[[:space:]]/}" ]; then echo "walk.sh: no line to run: the expected line was not in the command's output" > "$out"; return 1; fi
  bash -c "${prelude:+$prelude && }$line" > "$out" 2>&1
}
# A check whose command writes a log: the log is shown whether the check passed or not, so a failure says why.
check_logged() {
  local label="$1" log="$2"; shift 2
  local status=0
  "$@" > "$log" 2>&1 || status=$?
  show "$label (output)" "$log"
  check "$label" test "$status" = 0
}
cleanup() {
  for pid in "${pids[@]:-}"; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done
  # Every deployment the walk made: the CLI's ($name) and the one Studio's Deploy button made under its default name.
  if [ -n "${project:-}" ] && [ -d "${project:-}/.omega/deploy/local" ]; then
    for dir in "$project"/.omega/deploy/local/*/; do
      [ -d "$dir" ] || continue
      (cd "$project" && HOME="$home" "$omega" deploy teardown --local-docker --name "$(basename "$dir")" --yes >> "$work/logs/cleanup-teardown.txt" 2>&1)
    done
  fi
  docker image rm "$runtime" > "$work/logs/cleanup-runtime.txt" 2>&1
  # The Studio deploy builds the default runtime tag; it is removed only when the walk made it.
  if [ "${default_runtime_before:-1}" = 0 ]; then docker image rm "$default_runtime" > "$work/logs/cleanup-default-runtime.txt" 2>&1; fi
}
finish() {
  cleanup
  if [ "$failed" = 0 ]; then say "WALK PASSED (transcript $transcript)"; exit 0; fi
  say "WALK FAILED (transcript $transcript)"; exit 1
}
trap 'failed=1; finish' INT TERM

# --- 1. Install ------------------------------------------------------------------------------------------------
say "== 1. Install: pnpm pack:cli at $(git -C "$repo" rev-parse --short HEAD), then npm install -g the tarball it prints into a fresh prefix and HOME"
node_ok() { node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)'; }
check "node $(node -v) is 22.18 or later" node_ok
pack_flags="--out '$work/pack'"
if [ "$build" = 0 ]; then pack_flags="$pack_flags --no-build"; fi
mkdir -p "$work/prefix" "$work/home"
check "pnpm pack:cli $pack_flags (install, build, bundle, npm pack)" bash -c "cd '$repo' && pnpm pack:cli $pack_flags > '$work/logs/pack-cli.txt' 2>&1"
# Its whole output: pnpm's header, then one line per step, the log that keeps pnpm's and npm's output, the tarball and, last, the install line.
show "pnpm pack:cli (its whole output)" "$work/logs/pack-cli.txt"
tarball="$(sed -n 's/^CLI tarball: //p' "$work/logs/pack-cli.txt" | tail -1)"
check "pnpm pack:cli printed a tarball that exists" test -f "$tarball"
# pnpm prints its own header first (a blank line, two "> " lines, a blank line); the script's own lines follow it.
check "pnpm pack:cli printed at most 8 lines after pnpm's header" bash -c "test \$(grep -cv -e '^> ' -e '^\$' '$work/logs/pack-cli.txt') -le 8"
check "pnpm pack:cli ended with the install line" bash -c "test \"\$(tail -n 1 '$work/logs/pack-cli.txt')\" = 'npm install -g $tarball'"
check "pnpm pack:cli kept the steps' output in its log" test -s "$work/pack/pack-cli.log"
home="$work/home"
# The printed install line, with --prefix for a fresh folder.
check "npm install -g --prefix <fresh> $(basename "$tarball")" bash -c "HOME='$home' npm install -g --prefix '$work/prefix' '$tarball' > '$work/logs/npm-install.txt' 2>&1"
omega="$work/prefix/bin/omega"
export OMEGA_NO_UPDATE_CHECK=1 OMEGA_OFFLINE=1 OMEGA_FI_TRACING=off
check "omega --version" bash -c "HOME='$home' '$omega' --version > '$work/logs/version.txt' 2>&1"
show "omega --version" "$work/logs/version.txt"

# --- 2. Serve --------------------------------------------------------------------------------------------------
say "== 2. Serve: a fresh project with one agent, on the scripted fake model, under omega serve"
project="$work/support-bot"
mkdir -p "$project"
cp "$here/omega.agent.json" "$project/omega.agent.json"
show "omega.agent.json" "$project/omega.agent.json"
node "$here/fake-model.mjs" 127.0.0.1 0 "$work/logs/fake-model-requests.txt" > "$work/logs/fake-model.txt" 2>&1 &
pids+=($!)
check "the fake model listens on 127.0.0.1" bash -c "for i in \$(seq 50); do grep -q 'listening on' '$work/logs/fake-model.txt' && exit 0; sleep 0.2; done; exit 1"
fake_url="$(grep -o 'http://[0-9.]*:[0-9]*' "$work/logs/fake-model.txt")"
say "fake model: $fake_url"
(cd "$project" && HOME="$home" OLLAMA_HOST="$fake_url" exec "$omega" serve --port 0 --token-file .omega/serve/token --create-token-file > "$work/logs/serve.txt" 2> "$work/logs/serve-stderr.txt") &
serve_pid=$!
pids+=($serve_pid)
check "omega serve prints its Studio URL" bash -c "for i in \$(seq 150); do grep -q '^  Studio  http' '$work/logs/serve.txt' && exit 0; sleep 0.2; done; exit 1"
show "omega serve (stdout)" "$work/logs/serve.txt"
# Serve prints the Studio line in its Ready block, and in its start lines only when no Ready block follows; the walk reads the first.
studio_url="$(sed -n '/^  Studio  http/{s/^  Studio  \(http[^ ]*\).*/\1/p;q;}' "$work/logs/serve.txt")"
check "omega serve printed one Studio URL: $studio_url" bash -c "[[ '$studio_url' =~ ^http://[^[:space:]]+\$ ]]"
check "the agent loaded with no load error" bash -c "! grep -q 'load error' '$work/logs/serve.txt'"

# --- 3. Studio -------------------------------------------------------------------------------------------------
say "== 3. Studio: open $studio_url in headless Chromium, paste the token, send a message"
# Playwright: OMEGA_WALK_PLAYWRIGHT, else from this folder, else the workspace's (packages/studio-ui). Not found: each place and its error.
check_logged "Playwright loads" "$work/logs/playwright.txt" node "$here/walk.mjs" playwright
check_logged "Studio: key card, agent, message answered by the fake" "$work/logs/studio-serve.txt" node "$here/walk.mjs" serve "$studio_url" "$project/.omega/serve/token" "$work/shots"
check "the fake model answered Studio's message" grep -q 'POST /api/chat' "$work/logs/fake-model-requests.txt"
kill "$serve_pid" 2>/dev/null; wait "$serve_pid" 2>/dev/null

# --- 4. Local deploy -------------------------------------------------------------------------------------------
say "== 4. Local deploy: omega deploy --local-docker, as the deploy reference leads"
gateway="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')"
say "docker bridge gateway: $gateway (the container reaches the fake model here; 127.0.0.1 inside it is the container)"
node "$here/fake-model.mjs" "$gateway" 0 "$work/logs/fake-model-docker-requests.txt" > "$work/logs/fake-model-docker.txt" 2>&1 &
pids+=($!)
check "the fake model listens on the docker bridge" bash -c "for i in \$(seq 50); do grep -q 'listening on' '$work/logs/fake-model-docker.txt' && exit 0; sleep 0.2; done; exit 1"
docker_fake="$(grep -o 'http://[0-9.]*:[0-9]*' "$work/logs/fake-model-docker.txt")"
# The default deploy is managed. --rebuild-runtime: a runtime image an earlier omega built is reused as it is (it is
# matched by its contract label, not by omega's version), so the walk builds it from the omega it installed, into its own tag.
check "omega deploy --local-docker --rebuild-runtime (managed, the default)" bash -c "cd '$project' && HOME='$home' '$omega' deploy --local-docker --rebuild-runtime --runtime-image '$runtime' --name '$name' --env 'OLLAMA_HOST=$docker_fake' > '$work/logs/deploy.txt' 2>&1"
show "omega deploy --local-docker --rebuild-runtime --runtime-image $runtime" "$work/logs/deploy.txt"
check "the runtime was built from the installed package" grep -q "from this omega's own package" "$work/logs/deploy.txt"
check "the deployment record is a managed one" grep -q '"managed"' "$project/.omega/deploy/local/$name/deployment.json"
url="$(sed -n 's/^  URL  *\(http[^ ]*\).*/\1/p' "$work/logs/deploy.txt" | head -1)"
# The full summary prints a Token file row. The short one (a first deploy) does not; its call and runs lines name the file.
token_file="$(sed -n 's/^  Token file  *\([^ ]*\) (send.*/\1/p' "$work/logs/deploy.txt" | head -1)"
if [ -z "$token_file" ]; then token_file="$(sed -n 's/^    omega runs .* --token-file \([^ ]*\)$/\1/p' "$work/logs/deploy.txt" | head -1)"; fi
say "deployment: $url, token file $token_file"
check "the deploy printed its URL and a token file that exists" bash -c "[[ '$url' =~ ^http://[^[:space:]]+\$ ]] && test -s '$token_file'"

# --- 5. Call it ------------------------------------------------------------------------------------------------
say "== 5. Call it: the health check, the printed omega runs create --wait line, omega deploy status, then stop and start"
# The full summary's Next steps print a printf | curl health line. The short one leaves it out (its Details page has it), so the
# walk writes the same line from the printed URL and token file.
health_line="$(sed -n 's/^    \(printf .*curl .*\)$/\1/p' "$work/logs/deploy.txt" | head -1)"
if [ -n "$health_line" ]; then say "printed: $health_line"; else
  health_line="printf 'Authorization: Bearer %s\\n' \"\$(cat $token_file)\" | curl -sS -H @- $url/health"
  say "no health line printed; from the URL and token file: $health_line"
fi
check "the health line, run as written" run_printed "$health_line" "$work/logs/curl-health.txt"
show "curl /health" "$work/logs/curl-health.txt"
check "the deployment's health names it" grep -q "\"name\":\"$name\"" "$work/logs/curl-health.txt"
call_line="$(sed -n 's/^    \(omega runs create .*\)$/\1/p' "$work/logs/deploy.txt")"
say "printed: $call_line"
# Run as printed, with the installed omega first on PATH: it prints the agent's answer and nothing else.
answer="Scripted reply from the local fake model. You said: Hello"
call_prelude="cd '$project' && export HOME='$home' PATH='$work/prefix/bin':\"\$PATH\""
check "the printed call line, run as printed" run_printed "$call_line" "$work/logs/call.txt" "$call_prelude"
show "the call line's output" "$work/logs/call.txt"
check "the call line printed the agent's answer as plain text" test "$(cat "$work/logs/call.txt")" = "$answer"
check "the fake model on the docker bridge took the call" grep -q 'POST /api/chat' "$work/logs/fake-model-docker-requests.txt"
check_logged "the deployment's own Studio asks for its token file" "$work/logs/studio-deployed.txt" node "$here/walk.mjs" deployed "$url/" "$token_file" "$work/shots"
check "omega deploy status --local-docker exits 0" bash -c "cd '$project' && HOME='$home' '$omega' deploy status --local-docker --name '$name' > '$work/logs/status.txt' 2>&1"
show "omega deploy status" "$work/logs/status.txt"
check "omega deploy stop --local-docker --yes" bash -c "cd '$project' && HOME='$home' '$omega' deploy stop --local-docker --name '$name' --yes > '$work/logs/stop.txt' 2>&1"
show "omega deploy stop" "$work/logs/stop.txt"
check "a managed stop keeps the container running" grep -q 'the container keeps running' "$work/logs/stop.txt"
check "status after stop exits 1" bash -c "cd '$project' && HOME='$home' '$omega' deploy status --local-docker --name '$name' > '$work/logs/status-stopped.txt' 2>&1; test \$? = 1"
show "omega deploy status (stopped)" "$work/logs/status-stopped.txt"
check "omega deploy start --local-docker --yes" bash -c "cd '$project' && HOME='$home' '$omega' deploy start --local-docker --name '$name' --yes > '$work/logs/start.txt' 2>&1"
show "omega deploy start" "$work/logs/start.txt"
check "status after start exits 0" bash -c "cd '$project' && HOME='$home' '$omega' deploy status --local-docker --name '$name' > '$work/logs/status-started.txt' 2>&1"
show "omega deploy status (started)" "$work/logs/status-started.txt"
check "the printed call line after start" run_printed "$call_line" "$work/logs/call-started.txt" "$call_prelude"
show "the call line's output (after start)" "$work/logs/call-started.txt"
check "the started agent answered through the fake model" test "$(cat "$work/logs/call-started.txt")" = "$answer"
check "omega deploy teardown --local-docker --yes" bash -c "cd '$project' && HOME='$home' '$omega' deploy teardown --local-docker --name '$name' --yes > '$work/logs/teardown.txt' 2>&1"
show "omega deploy teardown" "$work/logs/teardown.txt"

# --- 4b. The Studio button -------------------------------------------------------------------------------------
say "== 4b. Studio's Deploy button, under omega dev (omega serve has none that deploys)"
# It deploys managed under the project's default name and builds the default runtime tag when it is missing.
if docker image inspect "$default_runtime" > /dev/null 2>&1; then default_runtime_before=1; else default_runtime_before=0; fi
(cd "$project" && HOME="$home" BROWSER=none OLLAMA_HOST="$fake_url" exec "$omega" dev --no-open > "$work/logs/dev.txt" 2> "$work/logs/dev-stderr.txt" < /dev/null) &
dev_pid=$!
pids+=($dev_pid)
check "omega dev prints its link" bash -c "for i in \$(seq 150); do grep -q '^Open http' '$work/logs/dev.txt' && exit 0; sleep 0.2; done; exit 1"
dev_link="$(sed -n 's/^Open \(http[^ ]*\).*/\1/p' "$work/logs/dev.txt")"
# Its output is a file, not a terminal, so the printed link holds `<key>` in place of the key: the key is in .omega/studio.key.
check "omega dev wrote its Studio key" test -s "$project/.omega/studio.key"
dev_link="${dev_link%%#*}#t=$(cat "$project/.omega/studio.key")"
check_logged "Studio Deploy: the panel's result" "$work/logs/studio-dev-deploy.txt" node "$here/walk.mjs" dev-deploy "$dev_link" "$work/shots"
check "the panel says Deployed." grep -q '^studio deploy panel: .*Deployed\.' "$work/logs/studio-dev-deploy.txt"
check "the omega dev terminal has no Studio Deploy error line" bash -c "! grep -q '^Studio Deploy: ' '$work/logs/dev-stderr.txt'"
kill "$dev_pid" 2>/dev/null; wait "$dev_pid" 2>/dev/null
find "$project/.omega/deploy/local" -mindepth 2 -maxdepth 2 -name deployment.json -not -path "*/$name/*" > "$work/logs/studio-deployments.txt"
show "the deployment record Studio's Deploy button made (torn down at the end)" "$work/logs/studio-deployments.txt"
check "Studio's Deploy button made a deployment record of its own" test -s "$work/logs/studio-deployments.txt"

finish
