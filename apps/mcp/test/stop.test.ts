/*
===========================================================================

stop.test.ts - a harness's stop file ends every tool (context.ts stopTools)

Player models called sro_connect over and over after the stop's logout, into
"Too many login attempts". Each test file runs in a process of its own, so
the stop set here stays here. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { guard, ok, stopTools } from "../src/context";

test("Once stopped by the operator, every tool says so and does nothing", async () => {
	let ran = 0;
	const tool = guard( () => (ran++, ok( "connected" )) );
	assert.equal( (await tool( {} )).content[0]!.text, "connected" );
	stopTools( "Stopped by the operator: end the session now." );
	const answer = await tool( {} );
	assert.equal( answer.isError, true );
	assert.match( answer.content[0]!.text, /Stopped by the operator/ );
	assert.equal( ran, 1, "the tool itself never ran again" );
});
