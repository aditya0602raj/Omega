import assert from "node:assert/strict";
import test from "node:test";
import { EnterpriseConnectorRegistry } from "@omega/core/connector-catalog";

test("OSS connector catalog reports the documented 400 connectors and 2,235 typed tools", () => {
  const stats = new EnterpriseConnectorRegistry().stats();
  assert.equal(stats.connectorCount, 400);
  assert.equal(stats.nativeApiConnectorCount, 171);
  assert.equal(stats.mcpRemoteConnectorCount, 227);
  assert.equal(stats.mcpLocalConnectorCount, 2);
  assert.equal(stats.toolCount, 2235);
});
