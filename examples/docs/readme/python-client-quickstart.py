# Python client quickstart against `docker compose up` (or `omega serve`) included in README.md.
import os
from omega_client import connect

url = os.environ.get("OMEGA_SERVER_URL", "http://127.0.0.1:4100")
token = os.environ["OMEGA_SERVE_TOKEN"]  # from: docker compose exec omega-studio cat /data/serve-token
client = connect(url, token, timeout=45)
thread = client.threads.create({"entryId": "support"})
run = client.runs.wait({"input": {"message": "Where is my order A-1001?"}}, thread_id=thread["id"])
print(f"status={run['status']} output={run['output']}")
