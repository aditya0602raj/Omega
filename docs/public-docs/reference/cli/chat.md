# omega chat
<!-- page: type=reference status=stub -->

Synopsis, subcommands, flags, examples and exit codes of `omega chat`.

## Local networking and TrajectDB auto-detection

When no explicit TrajectDB URL is configured, `omega chat` performs a short loopback health probe against `http://127.0.0.1:8090/health` to auto-detect a local TrajectDB instance.

To disable this loopback probe, set `OMEGA_TRAJECTDB_AUTODETECT=0` (or `OMEGA_OFFLINE=1`), or configure `trajectdb.autoDetect: false`.

