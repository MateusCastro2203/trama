// Holds a core open through withCore and prints its pid, so a test can kill this process and see what the core does.
import { withCore } from '../../src/team/compare.ts';

await withCore({ home: process.argv[2]!, env: { COOKIES_FAKE_SCRIPT: process.argv[3]! } }, async (_api, child) => {
  console.log(`CORE_PID ${child.pid}`);
  await new Promise(() => {});
});
