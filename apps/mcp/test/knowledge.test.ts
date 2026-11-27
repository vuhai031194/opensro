/*
===========================================================================

knowledge.test.ts - game facts are told only when this server confirms them

The checks run against a scratch server tree and scripted tables: a
constant read from Go source, a reviewed rule whose code then changes, a
shard setting, data that is missing. The real registry is checked for
the shape every fact needs. No game server and no game data.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FACTS } from "../src/facts";
import {
	goConstValue,
	goRegion,
	judge,
	localSettings,
	overviewAnswer,
	pinHash,
	readServerAnchors,
	SETTINGS_FILE,
	settingValue,
	topicAnswer,
	TOPICS,
	type FactDef,
	type GameTables
} from "../src/knowledge";

const GO = `package party

const (
	// minCreatorLevel is the creator's level gate.
	minCreatorLevel = 5
	OwnerLifetime   = 30 * time.Second
	berserkBaseMs int64 = 60_000
)

const murdererDrainRate = float64(float32(0.02))

var rates = Rates{100, 80, 70}

/*
================
shareBonus
================
*/
func shareBonus(members int) float32 {
	if members > 1 { // a "}" in a comment
		return 1 + float32(members-1)*0.1
	}
	return 1
}

func (r *Runtime) plan(
	division string,
	level int,
) bool {
	return level > 10
}
`;

/*
================
serverTree

A scratch server module holding one Go file and the settings catalogue.
================
*/
function serverTree( go: string ): string {
	const root = mkdtempSync( join( tmpdir(), "sro-knowledge-" ) );
	const write = ( rel: string, body: string ) => {
		mkdirSync( dirname( join( root, rel ) ), { recursive: true } );
		writeFileSync( join( root, rel ), body );
	};
	write( "internal/game/party/rules.go", go );
	write(
		SETTINGS_FILE,
		[
			`	{Env: "SRO_ALCHEMY_RATES", NomadVar: "alchemy_rates", Default: "on", Catalogue: true},`,
			`	{Env: "SRO_TEAM_DEATH_REVIVE", NomadVar: "team_death_revive", Default: "on"},`
		].join( "\n" )
	);
	return root;
}

const FILE = "internal/game/party/rules.go";
const SHARE_SHA = pinHash( goRegion( GO, "shareBonus" )! );

const noTables: GameTables = {
	rows: () => {
		throw new Error( "textdata leveldata.txt is missing" );
	},
	family: () => []
};

test("Go regions: functions with and without receivers, block constants, braces in comments", () => {
	assert.match( goRegion( GO, "shareBonus" )!, /^func shareBonus[\s\S]*return 1\n}$/ );
	assert.match(
		goRegion( GO, "plan" )!,
		/^func \(r \*Runtime\) plan\([\s\S]*level > 10\n}$/,
		"a signature over several lines"
	);
	assert.equal( goRegion( GO, "minCreatorLevel" ), "\tminCreatorLevel = 5" );
	assert.equal( goRegion( GO, "rates" ), "var rates = Rates{100, 80, 70}" );
	assert.equal( goRegion( GO, "missing" ), null );
});

test("Go constants read as numbers, durations in milliseconds", () => {
	assert.equal( goConstValue( "\tminCreatorLevel = 5" ), 5 );
	assert.equal( goConstValue( "\tOwnerLifetime   = 30 * time.Second" ), 30000 );
	assert.equal( goConstValue( "\tberserkBaseMs int64 = 60_000" ), 60000 );
	assert.equal( goConstValue( "const murdererDrainRate = float64(float32(0.02))" ), 0.02 );
	assert.equal( goConstValue( "const LevelCap int64 = 90 // the era's cap" ), 90 );
	assert.equal( goConstValue( "\tcap = otherCap + 1" ), null, "an expression is not a plain number" );
});

test("A setting is what a default deploy runs: the catalogue default, else native", () => {
	const source = [
		`{Env: "SRO_ALCHEMY_RATES", Default: "on", Catalogue: true},`,
		`{Env: "SRO_TEAM_DEATH_REVIVE", Default: "on"},`
	].join( "\n" );
	assert.deepEqual( settingValue( source, "SRO_ALCHEMY_RATES" ), { ok: true, value: "on" } );
	assert.deepEqual( settingValue( source, "SRO_TEAM_DEATH_REVIVE" ), { ok: true, value: "" } );
	assert.equal( settingValue( source, "SRO_NOPE" ).ok, false );
});

test("A fact is confirmed, differs or stays the server's own, from the shard's values", () => {
	const facts: FactDef[] = [
		{
			id: "party.create",
			topic: "party",
			server: [ { kind: "const", file: FILE, name: "minCreatorLevel" } ],
			tell: v => `Level ${v.c.minCreatorLevel} creates a party.`,
			wiki: { says: "level 5", sources: [ "http://x" ], era: "iSRO", agreement: "several" },
			holds: v => v.c.minCreatorLevel === 5
		},
		{
			id: "items.drop-owner",
			topic: "items",
			server: [ { kind: "const", file: FILE, name: "OwnerLifetime" } ],
			tell: v => `Drops are reserved for ${v.c.OwnerLifetime / 1000} s.`,
			wiki: { says: "about 20 seconds", sources: [ "http://x" ], era: "iSRO", agreement: "conflict" },
			holds: v => v.c.OwnerLifetime === 20000
		},
		{
			id: "alchemy.rates",
			topic: "alchemy",
			server: [ { kind: "setting", env: "SRO_ALCHEMY_RATES" } ],
			tell: v => `Rates setting: ${v.s.SRO_ALCHEMY_RATES}.`
		}
	];
	const anchors = readServerAnchors( serverTree( GO ), facts );
	const [party, drops, rates] = facts.map( f => judge( f, anchors, noTables ) );
	assert.equal( party.status, "confirmed" );
	assert.equal( party.text, "Level 5 creates a party." );
	assert.deepEqual( party.checked, [ "server party/rules.go" ] );
	assert.equal( drops.status, "differs" );
	assert.equal( drops.text, "Drops are reserved for 30 s." );
	assert.equal( rates.status, "shard" );
	assert.equal( rates.text, "Rates setting: on." );
});

test("A reviewed rule whose code changed, a renamed constant or missing data is withheld", () => {
	const facts: FactDef[] = [
		{
			id: "party.exp-share",
			topic: "party",
			server: [ { kind: "pin", file: FILE, name: "shareBonus", sha: SHARE_SHA } ],
			tell: () => "+10% a member."
		},
		{
			id: "party.create",
			topic: "party",
			server: [ { kind: "const", file: FILE, name: "minCreatorLevel" } ],
			tell: v => `Level ${v.c.minCreatorLevel}.`
		},
		{
			id: "progression.exp-table",
			topic: "progression",
			data: t => t.rows( "leveldata.txt" ),
			tell: () => "a table"
		}
	];
	// As reviewed: told.
	const before = readServerAnchors( serverTree( GO ), facts );
	assert.equal( judge( facts[0], before, noTables ).status, "shard" );
	// The rule changes (+20%) and the constant is renamed.
	const changed = GO.replace( "*0.1", "*0.2" ).replace( "minCreatorLevel = 5", "partyCreatorLevel = 5" );
	const after = readServerAnchors( serverTree( changed ), facts );
	const share = judge( facts[0], after, noTables ), create = judge( facts[1], after, noTables );
	assert.equal( share.status, "withheld" );
	assert.match( share.text, /shareBonus in party\/rules\.go changed since it was checked/ );
	assert.equal( create.status, "withheld" );
	assert.match( create.text, /minCreatorLevel is no longer in/ );
	assert.equal( judge( facts[2], after, noTables ).status, "withheld" );
	// Without the build's anchor file, nothing that needs the server is told.
	assert.equal( judge( facts[1], null, noTables ).status, "withheld" );
	const answer = topicAnswer( facts.map( f => judge( f, after, noTables ) ), "party" );
	assert.match( answer, /Not given, because they could not be checked/ );
	assert.doesNotMatch( answer, /\+10% a member/ );
});

test("The overview names every place where the guides are wrong for this server", () => {
	const verdicts = [
		{ id: "a", topic: "items", status: "differs", text: "Drops are reserved for 30 s.", checked: [] },
		{ id: "b", topic: "party", status: "confirmed", text: "Level 5 creates a party.", checked: [] },
		{ id: "c", topic: "party", status: "withheld", text: "changed", checked: [] }
	] as const;
	const text = overviewAnswer( verdicts );
	assert.match( text, /- items: 1 fact\n/ );
	assert.match( text, /- party: 1 fact \(1 withheld\)/ );
	assert.match( text, /guides are wrong for this server:\n- \[items\] Drops are reserved for 30 s\./ );
	assert.doesNotMatch( text, /Level 5 creates/ );
});

test("Every fact in the registry can be checked and judged", () => {
	const ids = new Set<string>();
	for ( const fact of FACTS ) {
		assert.ok( !ids.has( fact.id ), `${fact.id} is listed twice` );
		ids.add( fact.id );
		assert.ok( TOPICS.includes( fact.topic ), `${fact.id}: unknown topic` );
		assert.ok( fact.server?.length || fact.data, `${fact.id}: nothing checks it on this server` );
		if ( fact.wiki ) {
			assert.ok( fact.holds, `${fact.id}: a guide claim needs a verdict` );
			assert.ok( fact.wiki.sources.length, `${fact.id}: a guide claim needs its sources` );
			for ( const url of fact.wiki.sources ) assert.match( url, /^https?:\/\//, `${fact.id}: ${url}` );
		}
		for ( const a of fact.server ?? [] ) {
			if ( a.kind === "pin" ) {
				assert.match( a.sha, /^(?!0{16})[0-9a-f]{16}$/, `${fact.id}: ${a.name} was never reviewed` );
			}
		}
	}
});

test("A mastery's skill lines come from skilldata: the lowest mastery level of each line", () => {
	const row = ( codename: string, mastery: number, level: number ) => {
		const r = Array<string>( 63 ).fill( "0" );
		r[0] = "1";
		r[3] = codename;
		r[34] = String( mastery );
		r[36] = String( level );
		r[62] = "xxx";
		return r;
	};
	const tables: GameTables = {
		rows: () => [],
		family: () => [
			row( "SKILL_CH_WATER_HEAL_B_01", 276, 32 ),
			row( "SKILL_CH_WATER_HEAL_A_01", 276, 12 ),
			row( "SKILL_CH_WATER_SELFHEAL_A_01", 276, 5 ),
			row( "SKILL_CH_WATER_CURE_A_01", 276, 8 ),
			row( "SKILL_CH_FIRE_SHIELD_A_01", 275, 8 )
		]
	};
	const force = judge( FACTS.find( f => f.id === "masteries.force" )!, null, tables );
	assert.match( force.text, /heal another from mastery 12/ );
	assert.match( force.text, /self heal from mastery 5/ );
	assert.match( force.text, /no resurrection/ );
	assert.equal( force.status, "differs", "the guides' resurrection is not in this data" );
});

test("The local shard's own settings override the catalogue's deploy default", () => {
	const local = localSettings(
		[ "# comment", "LOCAL_SHARD_ID=global-official", "SRO_BETA_DROP_RATE = 20", "", "LOG_LEVEL=info" ].join( "\n" )
	);
	assert.equal( local.get( "SRO_BETA_DROP_RATE" ), "20" );
	assert.equal( local.has( "LOCAL_SHARD_ID" ), false, "LOCAL_ lines steer the runner, not the server" );
	assert.equal( localSettings( null ).size, 0 );
});
