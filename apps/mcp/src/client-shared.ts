/*
===========================================================================

client-shared.ts - what the client modules have in common

Constants, types and small functions that more than one of the client
modules (client.ts and client-*.ts) read.

===========================================================================
*/

// The gain notices: what the native HUD files under "gain" (hud/messages.ts:
// native type 1, the EXP and skill EXP keys). The EXP one's value is the
// EXP a kill paid (feedback.ts, 0x3056).
export const EXP_GAIN_NOTICE = "UIIT_MSG_STATE_GAIN_EXP_NEW";
// Berserk (Hwan): kills fill a gauge to BERSERK_FULL (the HUD's five orbs).
export const BERSERK_FULL = 5;

export const CHAT_CHANNELS: Record<number, string> = {
	1: "all",
	2: "whisper",
	3: "all",
	4: "party",
	5: "guild",
	// Ordinary chat from others arrives on 6 here, as does item-bought global chat.
	6: "all",
	7: "notice",
	11: "union"
};

export function chatChannelName( channel: number ): string {
	return CHAT_CHANNELS[channel] ?? `ch${channel}`;
}

// The spawn's rarity byte (CICMonster): 0 is an ordinary monster.
export const MONSTER_RANKS: Record<number, string> = {
	1: "champion",
	3: "unique",
	4: "giant",
	5: "titan",
	6: "elite",
	7: "strong elite",
	8: "unique",
	16: "party",
	17: "party champion",
	20: "party giant"
};

export function monsterRank( rarity: number | undefined ): string | undefined {
	return rarity ? MONSTER_RANKS[rarity] ?? `rank ${rarity}` : undefined;
}
