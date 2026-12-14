"""Cookbook 79 Python client: connects to an Omega deployment with zero external dependencies."""
import json
import sys
from omega_client import RemoteAgentError, connect


def run_client_demo(url: str, token: str) -> dict:
    with connect(url, token, timeout=15) as client:
        # 1. Discover entries served by the deployment.
        entries = client.entries()
        entry_id = entries["entries"][0]["id"]

        # 2. Create a stateful thread and run two turns on it.
        thread = client.threads.create({"entryId": entry_id})
        first = client.runs.wait({"input": "remember color=cobalt"}, thread_id=thread["id"])
        second = client.runs.wait({"input": "recall color"}, thread_id=thread["id"])
        state = client.threads.state(thread["id"])

        # 3. Verify bearer token is redacted from RemoteAgentError messages on HTTP 401.
        token_masked = False
        try:
            with connect(url, "wrong-token-value-12345", timeout=10) as bad_client:
                bad_client.entries()
        except RemoteAgentError as err:
            token_masked = "wrong-token-value-12345" not in str(err)

        return {
            "entryId": entry_id,
            "threadId": thread["id"],
            "firstOutput": first["output"],
            "secondOutput": second["output"],
            "stateValues": state["values"],
            "tokenMaskedOnError": token_masked,
        }


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.stderr.write("Usage: python3 client_demo.py <deployment-url> <bearer-token>\n")
        raise SystemExit(2)
    summary = run_client_demo(sys.argv[1], sys.argv[2])
    print(json.dumps(summary, sort_keys=True))
