// Prints the wall time of each import, in order, in one fresh process.
const specifiers = process.argv.slice(2);
for (const specifier of specifiers) {
  const target = specifier.startsWith(".") ? new URL(specifier, `file://${process.cwd()}/`).href : specifier;
  const start = performance.now();
  await import(target);
  console.log(`${(performance.now() - start).toFixed(1).padStart(7)} ms  ${specifier}`);
}
