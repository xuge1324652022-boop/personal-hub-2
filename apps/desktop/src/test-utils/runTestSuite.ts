/** 统一运行异步测试入口，并在断言失败时报告退出状态。 */

export function runTestSuite(suite: () => Promise<void>, failureMessage?: string): void {
  void suite().catch((error: unknown) => {
    if (failureMessage === undefined) {
      console.error(error);
    } else {
      console.error(failureMessage, error);
    }
    process.exit(1);
  });
}
