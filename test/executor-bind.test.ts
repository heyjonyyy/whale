import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadConfig } from "../src/config.js";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

test("the executor listens on loopback at the port .mcp.json points at unless HOST and PORT say otherwise", () => {
  const config = loadConfig({});
  const mcp = JSON.parse(read(".mcp.json")) as { mcpServers: { whale: { env: { EXECUTOR_URL: string } } } };
  assert.equal(`http://${config.host}:${config.port}`, mcp.mcpServers.whale.env.EXECUTOR_URL);
  assert.deepEqual([config.host, config.port], ["127.0.0.1", 8788]);
  const moved = loadConfig({ HOST: "0.0.0.0", PORT: "8080" });
  assert.deepEqual([moved.host, moved.port], ["0.0.0.0", 8080]);
});

test("the Docker image opts back into every interface on 8080", () => {
  assert.match(read("Dockerfile").split(/^FROM /m).at(-1) ?? "", /^ENV HOST=0\.0\.0\.0 PORT=8080$/m);
});
