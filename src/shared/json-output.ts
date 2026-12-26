export function writeJsonReport(report: object): void {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
