/*
===========================================================================

region-edge-correction.test.mjs - a stop on the border of two regions

The server ended a walk at a wall on a region's far edge, a hair short of it in
float64; the packet's float32 said 1920. The client refused that as no pose
and the session ended ("Invalid movement pose", a ride north of Hotan,
2026-12-04).

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { createWorldCore } = await import( "../../src/engine/runtime/simulation/worker/session/world/core.ts" );
// Where the packet that ended the session placed the player.
const REGION = 0x6287;
const STOP = { x: 940.01, y: 154.064835, z: 1919.99999999997 };
const GID = 7;
const CORRECTION = 0xb2f5;
const RESYNC = 0x3028;
const SOURCE_MOVE = 0x30e3;

/*
================
standing

A player in the world beside the border.
================
*/
function standing() {
	const core = createWorldCore( () => {} );
	core.bootstrap( {
		protocolVersion: 3,
		nativeResult: 1,
		refObjSnapshot: [],
		refItemSnapshot: [],
		localPlayerEntry: {
			modelRef: 1933,
			startProfile: { regionId: REGION, x: 948, y: 151, z: 1912, angle: 0 }
		}
	} );
	core.receive( { opcode: 0x32a6, payload: Buffer.from( [ GID, 0, 0, 0, 0, 0, 0, 0 ] ) }, 0 );
	return core;
}

/*
================
place

The server's word that the player stands at a point. Only the correction
carries its gid first.
================
*/
function place( core, opcode, at ) {
	const payload = Buffer.alloc( 20 ), offset = opcode === CORRECTION ? 4 : 0;
	payload.writeUInt32LE( GID, opcode === CORRECTION ? 0 : 16 );
	payload.writeUInt16LE( REGION, offset );
	payload.writeFloatLE( at.x, offset + 2 );
	payload.writeFloatLE( at.y, offset + 6 );
	payload.writeFloatLE( at.z, offset + 10 );
	core.receive( { opcode, payload }, 16 );
	core.step( 16, false );
	return core.take()?.events.find( e => e.kind === "gameplay" )?.state.pose;
}

for ( const opcode of [ CORRECTION, RESYNC, SOURCE_MOVE ] ) {
	test(`0x${opcode.toString( 16 )} at a region's far edge places the player there`, () => {
		for ( const at of [ STOP, { ...STOP, x: STOP.z, z: STOP.x } ] ) {
			const core = standing(), pose = place( core, opcode, at );
			assert.equal( pose?.regionId, REGION );
			assert.ok( pose.x < 1920 && pose.z < 1920, `inside its region: ${pose.x}, ${pose.z}` );
			assert.ok( Math.hypot( pose.x - at.x, pose.z - at.z ) < .001, `where it stopped: ${pose.x}, ${pose.z}` );
			core.dispose();
		}
	});
}

test("a position past the edge is still refused", () => {
	const core = standing();
	assert.throws( () => place( core, CORRECTION, { ...STOP, z: 1920.5 } ), /Invalid movement pose/ );
	core.dispose();
});
