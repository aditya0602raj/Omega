# README "Call Omega from Python": list what a local Omega server serves, with no model key.
# Start the server with `docker compose up` (README, Option B), then from the checkout root:
#   OMEGA_TOKEN=$(docker compose exec omega-server cat /data/serve-token) python3 examples/docs/readme/connect.py
import os

from omega_client import connect

client = connect(os.environ.get("OMEGA_URL", "http://127.0.0.1:4100"), os.environ["OMEGA_TOKEN"])
for entry in client.entries()["entries"]:
    print(f"{entry['id']} ({entry['kind']}): {entry['label']}")
