// Put this at the VERY TOP of every E3 test file:
//
//   import "./helpers/requireE3Runner.js";
//
// Importing it checks that the E3 runner is active. Outside the runner it throws, so the E3 file stops before it
// connects to anything or creates anything. (See e3Guard.js.)
import { assertE3RunnerActive } from "./e3Guard.js";

assertE3RunnerActive();
