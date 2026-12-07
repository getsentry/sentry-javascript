// Clear GitHub's injected debug flag after Node starts so cache actions skip archive listings.
// This leaves repository-wide diagnostics enabled.
delete process.env.RUNNER_DEBUG;
