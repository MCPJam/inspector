// Vitest reporter. A slow import calls for a different fix from a slow test.
export default class TestCost {
  onTestRunEnd(files) {
    const rows = files.map((file) => {
      const d = file.diagnostic();
      const resources = file.meta().resources;
      const tests = [...file.children.allTests()];
      const flaky = tests.filter((test) => test.diagnostic()?.flaky);
      const setup = d.environmentSetupDuration + d.setupDuration;
      return {
        file: file.relativeModuleId,
        project: file.project.name,
        tests: tests.length,
        setupMs: Math.round(setup),
        importMs: Math.round(d.collectDuration),
        testMs: Math.round(d.duration),
        cpuMs: resources && Math.round(resources.cpu),
        timersDelta: resources?.timers,
        listeners: resources?.listeners,
        flaky: flaky.length,
      };
    });
    const cost = (row) => row.setupMs + row.importMs + row.testMs;
    console.table(rows.sort((a, b) => cost(b) - cost(a)));
    console.log(
      "CPU covers tests and hooks. Check positive live timer deltas and remaining persistent window/document listeners. Flaky counts retries that passed.",
    );
  }
}
