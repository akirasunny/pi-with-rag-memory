# bug-fix-demo

This fixture is the sample repository for the test generation and repair task (3.7 v2, task 2).

`src/auth/session-policy.ts` compares only the date portions of the expiry time and the current time. A session that expires earlier on the same day is therefore still accepted. The tests check the instant before expiry, the exact expiry time, and times after expiry.

Run the fixture suite from this directory with Node.js 22.19 or later and the project dependencies installed:

```bash
npm test
```

The baseline has seven tests. Four pass and three fail. After the repair, all seven should pass.
