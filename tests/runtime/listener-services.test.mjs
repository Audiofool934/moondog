import assert from "node:assert/strict";
import test from "node:test";

import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { swapDomainServices } from "../../src/runtime/listener-services.mjs";

// Domain services that only a taste build uses, with one fictional row to read.
function services(name, log) {
  const make = (label) => ({ getProfileBuildContext: () => ({ input: { evidence: new Map([["row", {}]]), input_digest: name }, store: { current: () => null } }),
    fork: () => make(`${label} fork`), close: () => log.push(`${label} closed`) });
  return make(name);
}

test("an import leaves the old store open for a taste build in another client, and closes it when the build ends", async () => {
  const log = [];
  const first = services("old", log);
  const main = new MoondogApplication({ domainServices: first });
  const other = new MoondogApplication({ domainServices: first.fork(), ownsServices: false });
  for (const application of [main, other]) application.profileBuildReady = () => true;
  const connecting = Promise.withResolvers();
  const build = other.buildListenerProfile({ runtimeFactory: () => connecting.promise });
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const retired = new Set();
  swapDomainServices([main, other], { domainServices: services("new", log) }, retired);
  assert.equal(main.getProfileBuildContext().input.input_digest, "new");
  assert.deepEqual([log, retired.size, other.buildingProfile], [[], 1, true]);
  connecting.resolve({ publicStatus: () => ({ state: "not_configured" }) });
  await assert.rejects(build, { code: "profile_model_required" });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual([log, retired.size], [["old fork closed", "old closed"], 0]);
  // With no build under way it closes at once.
  swapDomainServices([main, other], { domainServices: null, domainServicesError: null }, retired);
  assert.deepEqual(log.slice(2), ["new fork closed", "new closed"]);
});
