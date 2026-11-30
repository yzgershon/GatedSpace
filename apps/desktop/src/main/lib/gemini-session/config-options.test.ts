import { expect, test } from "bun:test";
import { personalModelControls } from "./config-options";

test("categorizes provider-specific IDs while preserving the exact configuration and choice values", () => {
	const options = [{ value: "private-token", name: "Extra" }];
	const control = { type: "select", currentValue: "private-token", options };
	const controls = personalModelControls([
		{ ...control, id: "catalog-id", category: "model" },
		{ ...control, id: "reasoning-id", category: "thinking_level" },
		{ ...control, id: "thought_level" },
		{ ...control, id: "permission", category: "mode" },
	]);
	expect(controls.map(({ id, kind }) => [id, kind])).toEqual([
		["catalog-id", "model"],
		["reasoning-id", "effort"],
		["thought_level", "effort"],
	]);
	expect(controls[1].options).toEqual(options);
	expect(controls[1].currentValue).toBe("private-token");
});
