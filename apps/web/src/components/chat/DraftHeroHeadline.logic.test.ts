import { expect, it } from "vite-plus/test";

import { greetingForHour } from "./DraftHeroHeadline.logic";

it.each([
  { hour: 0, greeting: "Good evening" },
  { hour: 1, greeting: "Good evening" },
  { hour: 4, greeting: "Good evening" },
  { hour: 5, greeting: "Good morning" },
  { hour: 11, greeting: "Good morning" },
  { hour: 12, greeting: "Good afternoon" },
  { hour: 17, greeting: "Good afternoon" },
  { hour: 18, greeting: "Good evening" },
  { hour: 23, greeting: "Good evening" },
])("at $hour:00 the greeting is $greeting", ({ hour, greeting }) => {
  expect(greetingForHour(hour)).toBe(greeting);
});
