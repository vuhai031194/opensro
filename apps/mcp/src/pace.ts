/*
===========================================================================

pace.ts - commands leave no faster than the server takes them

The server's inbound budget is 25 frames a second with a burst of 75
(transport/ratelimit.go), sized for a person at the keyboard, and it
drops what comes past it without a word. The AI sold 83 items in a second
and a half: one sale was dropped, its answer never came, and 90 s later
the client ended the session ("Inventory transaction timed out",
playtest, 2026-11-28). Pacer holds the same kind of bucket, smaller, and
sends in order what it has to hold back.

===========================================================================
*/

/*
================
Pacer
================
*/
export class Pacer {
	private tokens: number;
	private last = Date.now();
	private readonly held: (() => void)[] = [];
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor( private readonly perSecond: number, private readonly burst: number ) {
		this.tokens = burst;
	}

	// Send now when the budget allows and nothing waits ahead, else in turn.
	run( send: () => void ) {
		this.held.push( send );
		this.drain();
	}

	// The session ended: what still waits belongs to it.
	clear() {
		this.held.length = 0;
		if ( this.timer ) clearTimeout( this.timer );
		this.timer = null;
	}

	private drain() {
		const now = Date.now();
		this.tokens = Math.min( this.burst, this.tokens + (now - this.last) / 1000 * this.perSecond );
		this.last = now;
		while ( this.held.length && this.tokens >= 1 ) {
			this.tokens--;
			this.held.shift()!();
		}
		if ( !this.held.length || this.timer ) return;
		this.timer = setTimeout( () => {
			this.timer = null;
			this.drain();
		}, Math.max( 1, Math.ceil( (1 - this.tokens) / this.perSecond * 1000 ) ) );
	}
}

// A world entered again in full takes a second or two; a command older than
// this when it is done belongs to a moment long gone.
const ENTRY_HOLD_MS = 10000;

/*
================
EntryHold

The commands given while the character enters the same world again: the
server asks for it each time someone opens a window on the AI's character
(transport/mirror.go). Refused, one such second ended whole errands with
"Not in the world" (playtest, 2026-12-03); held, they go out once the world
is back. A connection that was lost holds nothing.
================
*/
export class EntryHold {
	private leftAt = 0;
	private waiting: (() => void)[] = [];

	phase( from: string, to: string, now = Date.now() ) {
		if ( from === "world" && to === "entering-world" ) this.leftAt = now;
		else if ( to !== "world" && to !== "entering-world" ) this.clear();
	}

	holds( now = Date.now() ): boolean {
		return this.leftAt > 0 && now - this.leftAt < ENTRY_HOLD_MS;
	}

	add( send: () => void ) {
		this.waiting.push( send );
	}

	// The world is back and answered: what still makes sense goes out in order.
	release( now = Date.now() ) {
		const sends = this.holds( now ) ? this.waiting : [];
		this.clear();
		for ( const send of sends ) send();
	}

	clear() {
		this.leftAt = 0;
		this.waiting = [];
	}
}
