// Execute the production ready gate with controlled render callbacks and time.
const fs = require("fs"),
  vm = require("vm"),
  assert = require("assert/strict"),
  path = require("path");
const ts = require("typescript");
const source = fs.readFileSync(path.join(__dirname, "../src/SlideController/index.ts"), "utf8");
const ast = ts.createSourceFile("controller.ts", source, ts.ScriptTarget.Latest, true);
let initializer;
function visit(node) {
  if (ts.isPropertyDeclaration(node) && node.name.getText(ast) === "readyPromise")
    initializer = node.initializer.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert(initializer);
const timers = [];
let now = 12.5;
const code = ts.transpileModule(
  "class Gate { ready=false; destroyed=false; isLazySetupMode(){return false;} readyPromise=" +
    initializer +
    "; } globalThis.Gate=Gate;",
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }
).outputText;
const env = {
  Promise,
  Date: { now: () => 1790000000000 + now },
  performance: { now: () => now },
  log() {},
  setTimeout: fn => timers.push(fn),
};
vm.runInNewContext(code, env);
(async () => {
  const gate = new env.Gate();
  gate.resolveReady(0);
  gate.resolveReady(1);
  assert.equal(gate.initializationReadyTime, undefined, "render alone is not readiness");
  now = 1000.25;
  timers.shift()();
  await gate.readyPromise;
  assert.equal(gate.initializationReadyTime.sourceMonoMs, 1000.25);
  now = 2000;
  timers.shift()();
  gate.resolveReady(2);
  assert.equal(
    gate.initializationReadyTime.sourceMonoMs,
    1000.25,
    "later render/page callbacks cannot move T5"
  );
  const dead = new env.Gate();
  dead.resolveReady(0);
  dead.destroyed = true;
  timers.shift()();
  assert.equal(dead.initializationReadyTime, undefined, "disposed controllers never complete");
  console.log("PASS production Slide ready gate: source time, repeated renders and disposal");
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
