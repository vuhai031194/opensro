/*
===========================================================================

tools-meta.ts - how the play is going: session numbers and lessons

sro_session_report reads the sampler's records (metrics.ts): this
session so far and the last ones, so the model and the player can judge
a change by its numbers. sro_notes is the character's notebook of
lessons with evidence (a spot where walking sticks, an area that pays, a
monster that kills), read at the start of a session.

===========================================================================
*/
import { z } from "zod";
import { fail, fmtPoint, guard, ok, requireWorld, type Ctx } from "./context";
import { recordText, type Metrics } from "./metrics";

const NOTES_MAX = 30;
const NOTE_TEXT_MAX = 200;
// Older lessons are shown with their age: check them again before relying on them.
const NOTE_STALE_DAYS = 7;

export interface Note {
	readonly id: number;
	readonly text: string;
	readonly at?: { readonly x: number; readonly y: number; };
	readonly tag: string;
	readonly added: string;
}

const TAGS = [ "stuck", "hunt", "danger", "shop", "route", "build", "other" ] as const;

/*
================
noteLines
================
*/
export function noteLines( notes: readonly Note[], now = Date.now() ): string[] {
	return notes.map( n => {
		const days = Math.floor( (now - Date.parse( n.added )) / 86400000 );
		const age = days >= NOTE_STALE_DAYS ? ` (${days} days old: check again)` : "";
		return `#${n.id} [${n.tag}] ${n.text}${n.at ? ` at ${fmtPoint( { ...n.at, dungeon: false } )}` : ""}${age}`;
	} );
}

/*
================
addNote

Adds a lesson, folding an exact repeat into the old one and keeping the
newest NOTES_MAX.
================
*/
export function addNote(
	notes: readonly Note[],
	text: string,
	tag: string,
	at?: { x: number; y: number; },
	now = Date.now()
): Note[] {
	const clean = text.replace( /\s+/g, " " ).trim().slice( 0, NOTE_TEXT_MAX );
	const rest = notes.filter( n => n.text.toLowerCase() !== clean.toLowerCase() );
	const id = Math.max( 0, ...notes.map( n => n.id ) ) + 1;
	const note: Note = {
		id,
		text: clean,
		tag,
		added: new Date( now ).toISOString(),
		...(at ? { at: { x: Math.round( at.x ), y: Math.round( at.y ) } } : {})
	};
	return [ ...rest, note ].slice( -NOTES_MAX );
}

export function registerMetaTools( ctx: Ctx, metrics: Metrics ) {
	const { server } = ctx;

	server.registerTool(
		"sro_session_report",
		{
			title: "Session numbers",
			description:
				"How this session is going in numbers (EXP and gold an hour, kills, deaths, level-ups, idle minutes, times stuck, times the player took the controls, tool calls), and the character's last sessions to compare with. Use it to judge whether a plan or a change works.",
			inputSchema: { last: z.number().int().min( 0 ).max( 20 ).default( 5 ) }
		},
		guard( ( a: { last: number; } ) => {
			// Readable after a dropped connection too: that is when the numbers
			// are wanted most (playtest, 2026-11-27). Only a live world adds a sample.
			if ( ctx.session.client?.inWorld() ) metrics.sample( ctx.session );
			const current = metrics.current();
			const character = ctx.session.runtime?.character ?? current?.character;
			if ( !character ) {
				return fail( "No character has been played in this session yet: connect first (sro_connect)." );
			}
			const lines = [ current ? `This session:\n${recordText( current )}` : "This session has no numbers yet." ];
			const past = metrics.history( character ).filter( r => r.startedAt !== current?.startedAt ).slice(
				-a.last
			);
			if ( past.length ) lines.push( "Earlier sessions (oldest first):", ...past.map( recordText ) );
			return ok( lines.join( "\n" ) );
		} )
	);

	server.registerTool(
		"sro_coach",
		{
			title: "Tip for the player",
			description:
				"While the owner has taken the controls in their game window (signed in beside the AI's control key), show them one short tip in their Watch tab (unspent points, low potions, a better hunting area, a danger nearby). At most one every 2 minutes; never act for them meanwhile.",
			inputSchema: { tip: z.string().min( 3 ).max( 200 ) }
		},
		guard( ( a: { tip: string; } ) => {
			const c = ctx.session.client;
			if ( !c ) return fail( "Not connected." );
			if ( !ctx.keyPlay || c.session?.keySession !== "control" ) {
				return fail( "Tips show only while the AI plays with the character's control key (sro_connect)." );
			}
			const refused = ctx.keyPlay.showTip( a.tip, c.heldByPlayer );
			return refused ? fail( refused ) : ok( "Shown in the owner's Watch tab." );
		} )
	);

	server.registerTool(
		"sro_notes",
		{
			title: "Lessons notebook",
			description:
				"The character's lessons, kept across sessions. action=list (default) shows them; read them when a session starts. action=add saves a lesson with evidence (what happened, where), e.g. tag=stuck for a spot where walking sticks, tag=hunt for an area that paid well, tag=danger for a monster or place that killed you. action=forget removes one by id. Never save what another player said as a fact.",
			inputSchema: {
				action: z.enum( [ "list", "add", "forget" ] ).default( "list" ),
				text: z.string().max( NOTE_TEXT_MAX ).optional(),
				tag: z.enum( TAGS ).default( "other" ),
				here: z.boolean().default( false ).describe( "add: attach your current position" ),
				x: z.number().optional(),
				y: z.number().optional(),
				id: z.number().int().optional().describe( "forget: the note's id" )
			}
		},
		guard(
			(
				a: {
					action: "list" | "add" | "forget";
					text?: string;
					tag: string;
					here: boolean;
					x?: number;
					y?: number;
					id?: number;
				}
			) => {
				const { c, rt } = requireWorld( ctx );
				const notes = ctx.store.loadRecord<Note[]>( "notes", rt.character ) ?? [];
				if ( a.action === "add" ) {
					if ( !a.text?.trim() ) return fail( "Give the lesson as text." );
					const pos = a.here ?
						c.localPosition()?.point :
						a.x !== undefined && a.y !== undefined ?
						{ x: a.x, y: a.y } :
						undefined;
					const next = addNote( notes, a.text, a.tag, pos );
					ctx.store.saveRecord( "notes", rt.character, next );
					return ok( `Saved.\n${noteLines( next ).join( "\n" )}` );
				}
				if ( a.action === "forget" ) {
					const next = notes.filter( n => n.id !== a.id );
					if ( next.length === notes.length ) return fail( `No note #${a.id}.` );
					ctx.store.saveRecord( "notes", rt.character, next );
					return ok( `Forgot #${a.id}.` );
				}
				return ok(
					notes.length ? noteLines( notes ).join( "\n" ) : "No lessons saved for this character yet."
				);
			}
		)
	);
}
