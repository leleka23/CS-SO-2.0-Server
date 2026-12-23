/**
 * CS:SO Bot control
 *
 * Convenient admin menu / commands for the built-in CS:GO style bot commands
 * of Source Offensive 2.0.
 *
 * Menu:   sm_bots   (chat: !bots)
 *
 * Direct commands (admin, generic flag):
 *   sm_bot_add [t|ct] [count]   - add bots
 *   sm_bot_kick                 - remove all bots
 *   sm_bot_kill                 - kill all bots
 *   sm_bot_crouch [0|1]         - make bots crouch
 *   sm_bot_stop [0|1]           - bots stand still
 *   sm_bot_freeze [0|1]         - freeze bots
 *   sm_bot_walk [0|1]           - bots walk only
 *   sm_bot_dontshoot [0|1]      - bots do not shoot
 *   sm_bot_quota <n>            - bot quota
 *   sm_bot_difficulty <0..3>    - 0 easy, 1 normal, 2 hard, 3 expert
 *   sm_bot_place                - move a bot in front of you
 *   sm_bot_status               - print current settings
 */

#pragma semicolon 1
#pragma newdecls required

#include <sourcemod>
#include <sdktools>

#define PLUGIN_VERSION "1.0.0"
#define WEAPON_COUNT 9

char g_sWeaponCvars[WEAPON_COUNT][] =
{
	"bot_all_weapons",
	"bot_rifles_only",
	"bot_pistols_only",
	"bot_knives_only",
	"bot_snipers_only",
	"bot_sub_machine_guns_only",
	"bot_shotguns_only",
	"bot_machine_guns_only",
	"bot_grenades_only"
};

char g_sWeaponNames[WEAPON_COUNT][] =
{
	"All weapons",
	"Rifles only",
	"Pistols only",
	"Knives only",
	"Snipers only",
	"SMGs only",
	"Shotguns only",
	"Machine guns only",
	"Grenades only"
};

public Plugin myinfo =
{
	name        = "CS:SO Bot control",
	author      = "opencode",
	description = "Bot menu for Source Offensive 2.0",
	version     = PLUGIN_VERSION,
	url         = ""
};

public void OnPluginStart()
{
	RegAdminCmd("sm_bots", Command_Menu, ADMFLAG_GENERIC, "Bot control menu");
	RegAdminCmd("sm_bot_add", Command_Add, ADMFLAG_GENERIC, "sm_bot_add [t|ct] [count]");
	RegAdminCmd("sm_bot_kick", Command_Kick, ADMFLAG_GENERIC, "Remove all bots");
	RegAdminCmd("sm_bot_kill", Command_Kill, ADMFLAG_GENERIC, "Kill all bots");
	RegAdminCmd("sm_bot_crouch", Command_Crouch, ADMFLAG_GENERIC, "sm_bot_crouch [0|1]");
	RegAdminCmd("sm_bot_stop", Command_Stop, ADMFLAG_GENERIC, "sm_bot_stop [0|1]");
	RegAdminCmd("sm_bot_freeze", Command_Freeze, ADMFLAG_GENERIC, "sm_bot_freeze [0|1]");
	RegAdminCmd("sm_bot_walk", Command_Walk, ADMFLAG_GENERIC, "sm_bot_walk [0|1]");
	RegAdminCmd("sm_bot_dontshoot", Command_NoShoot, ADMFLAG_GENERIC, "sm_bot_dontshoot [0|1]");
	RegAdminCmd("sm_bot_quota", Command_Quota, ADMFLAG_GENERIC, "sm_bot_quota <n>");
	RegAdminCmd("sm_bot_difficulty", Command_Difficulty, ADMFLAG_GENERIC, "sm_bot_difficulty <0..3>");
	RegAdminCmd("sm_bot_place", Command_Place, ADMFLAG_GENERIC, "Move a bot in front of you");
	RegAdminCmd("sm_bot_status", Command_Status, ADMFLAG_GENERIC, "Show bot settings");
}

/* ------------------------------------------------------------------ menu */

void ShowMainMenu(int client)
{
	Menu menu = new Menu(MenuHandler_Main);
	menu.SetTitle("Bot control  |  bots: %d  |  quota: %d  |  skill: %d",
		CountBots(), GetCvarInt("bot_quota", -1), GetCvarInt("bot_difficulty", -1));

	menu.AddItem("add_t", "Add bot to T");
	menu.AddItem("add_ct", "Add bot to CT");
	menu.AddItem("kick", "Kick all bots");
	menu.AddItem("kill", "Kill all bots");
	AddToggleItem(menu, "crouch", "Bots crouch", "bot_crouch");
	AddToggleItem(menu, "stop", "Bots stand still", "bot_stop");
	AddToggleItem(menu, "freeze", "Freeze bots", "bot_freeze");
	AddToggleItem(menu, "walk", "Bots walk only", "bot_walk");
	AddToggleItem(menu, "dontshoot", "Bots do not shoot", "bot_dont_shoot");
	menu.AddItem("weapon", "Bot weapons...");
	menu.AddItem("difficulty", "Bot difficulty...");
	menu.AddItem("quota", "Bot quota...");
	menu.AddItem("place", "Place bot in front of me");
	menu.AddItem("status", "Show settings");

	menu.ExitButton = true;
	menu.Display(client, MENU_TIME_FOREVER);
}

public int MenuHandler_Main(Menu menu, MenuAction action, int param1, int param2)
{
	if (action == MenuAction_Select)
	{
		char info[32];
		menu.GetItem(param2, info, sizeof(info));

		if (StrEqual(info, "add_t"))
		{
			ServerCommand("bot_add_t");
			ReplyToCommand(param1, "[BOTS] Adding a bot to T.");
		}
		else if (StrEqual(info, "add_ct"))
		{
			ServerCommand("bot_add_ct");
			ReplyToCommand(param1, "[BOTS] Adding a bot to CT.");
		}
		else if (StrEqual(info, "kick"))
		{
			ServerCommand("bot_kick");
			ReplyToCommand(param1, "[BOTS] Kicking all bots.");
		}
		else if (StrEqual(info, "kill"))
		{
			ServerCommand("bot_kill");
			ReplyToCommand(param1, "[BOTS] Killing all bots.");
		}
		else if (StrEqual(info, "crouch"))
		{
			ToggleCvar("bot_crouch", param1);
		}
		else if (StrEqual(info, "stop"))
		{
			ToggleCvar("bot_stop", param1);
		}
		else if (StrEqual(info, "freeze"))
		{
			ToggleCvar("bot_freeze", param1);
		}
		else if (StrEqual(info, "walk"))
		{
			ToggleCvar("bot_walk", param1);
		}
		else if (StrEqual(info, "dontshoot"))
		{
			ToggleCvar("bot_dont_shoot", param1);
		}
		else if (StrEqual(info, "weapon"))
		{
			ShowWeaponMenu(param1);
			return 0;
		}
		else if (StrEqual(info, "difficulty"))
		{
			ShowDifficultyMenu(param1);
			return 0;
		}
		else if (StrEqual(info, "quota"))
		{
			ShowQuotaMenu(param1);
			return 0;
		}
		else if (StrEqual(info, "place"))
		{
			PlaceBot(param1);
		}
		else if (StrEqual(info, "status"))
		{
			PrintStatus(param1);
		}

		ShowMainMenu(param1);
	}
	else if (action == MenuAction_End)
	{
		delete menu;
	}

	return 0;
}

void ShowWeaponMenu(int client)
{
	Menu menu = new Menu(MenuHandler_Weapon);
	menu.SetTitle("Bot weapons");

	char info[8];
	for (int i = 0; i < WEAPON_COUNT; i++)
	{
		IntToString(i, info, sizeof(info));
		menu.AddItem(info, g_sWeaponNames[i]);
	}

	menu.ExitBackButton = true;
	menu.ExitButton = true;
	menu.Display(client, MENU_TIME_FOREVER);
}

public int MenuHandler_Weapon(Menu menu, MenuAction action, int param1, int param2)
{
	if (action == MenuAction_Select)
	{
		char info[8];
		menu.GetItem(param2, info, sizeof(info));

		int mode = StringToInt(info);
		if (mode >= 0 && mode < WEAPON_COUNT)
		{
			for (int i = 0; i < WEAPON_COUNT; i++)
			{
				ServerCommand("%s %d", g_sWeaponCvars[i], (i == mode) ? 1 : 0);
			}
			ReplyToCommand(param1, "[BOTS] Weapon mode: %s", g_sWeaponNames[mode]);
		}

		ShowMainMenu(param1);
	}
	else if (action == MenuAction_Cancel && param2 == MenuCancel_ExitBack)
	{
		ShowMainMenu(param1);
	}
	else if (action == MenuAction_End)
	{
		delete menu;
	}

	return 0;
}

void ShowDifficultyMenu(int client)
{
	Menu menu = new Menu(MenuHandler_Difficulty);
	menu.SetTitle("Bot difficulty (current: %d)", GetCvarInt("bot_difficulty", -1));

	menu.AddItem("0", "0 - Easy");
	menu.AddItem("1", "1 - Normal");
	menu.AddItem("2", "2 - Hard");
	menu.AddItem("3", "3 - Expert");

	menu.ExitButton = true;
	menu.Display(client, MENU_TIME_FOREVER);
}

public int MenuHandler_Difficulty(Menu menu, MenuAction action, int param1, int param2)
{
	if (action == MenuAction_Select)
	{
		char info[8];
		menu.GetItem(param2, info, sizeof(info));

		SetCvar("bot_difficulty", StringToInt(info), param1);
		ShowMainMenu(param1);
	}
	else if (action == MenuAction_End)
	{
		delete menu;
	}

	return 0;
}

void ShowQuotaMenu(int client)
{
	Menu menu = new Menu(MenuHandler_Quota);
	menu.SetTitle("Bot quota (current: %d)", GetCvarInt("bot_quota", -1));

	menu.AddItem("0", "0 bots");
	menu.AddItem("2", "2 bots");
	menu.AddItem("4", "4 bots");
	menu.AddItem("6", "6 bots");
	menu.AddItem("8", "8 bots");
	menu.AddItem("10", "10 bots");

	menu.ExitButton = true;
	menu.Display(client, MENU_TIME_FOREVER);
}

public int MenuHandler_Quota(Menu menu, MenuAction action, int param1, int param2)
{
	if (action == MenuAction_Select)
	{
		char info[8];
		menu.GetItem(param2, info, sizeof(info));

		SetCvar("bot_quota", StringToInt(info), param1);
		ShowMainMenu(param1);
	}
	else if (action == MenuAction_End)
	{
		delete menu;
	}

	return 0;
}

/* -------------------------------------------------------------- commands */

public Action Command_Menu(int client, int args)
{
	if (client == 0)
	{
		PrintStatus(client);
		return Plugin_Handled;
	}

	ShowMainMenu(client);
	return Plugin_Handled;
}

public Action Command_Add(int client, int args)
{
	char team[16] = "auto";
	char countStr[8] = "1";

	if (args >= 1)
	{
		GetCmdArg(1, team, sizeof(team));
	}
	if (args >= 2)
	{
		GetCmdArg(2, countStr, sizeof(countStr));
	}

	int count = StringToInt(countStr);
	if (count < 1)
	{
		count = 1;
	}
	if (count > 20)
	{
		count = 20;
	}

	char cmd[32];
	if (StrEqual(team, "t", false) || StrEqual(team, "terror", false))
	{
		strcopy(cmd, sizeof(cmd), "bot_add_t");
	}
	else if (StrEqual(team, "ct", false) || StrEqual(team, "counter", false))
	{
		strcopy(cmd, sizeof(cmd), "bot_add_ct");
	}
	else
	{
		strcopy(cmd, sizeof(cmd), "bot_add");
	}

	for (int i = 0; i < count; i++)
	{
		ServerCommand("%s", cmd);
	}

	ReplyToCommand(client, "[BOTS] %s x%d.", cmd, count);
	return Plugin_Handled;
}

public Action Command_Kick(int client, int args)
{
	ServerCommand("bot_kick");
	ReplyToCommand(client, "[BOTS] Kicking all bots.");
	return Plugin_Handled;
}

public Action Command_Kill(int client, int args)
{
	ServerCommand("bot_kill");
	ReplyToCommand(client, "[BOTS] Killing all bots.");
	return Plugin_Handled;
}

public Action Command_Crouch(int client, int args)
{
	return SetOrToggle(client, args, "bot_crouch");
}

public Action Command_Stop(int client, int args)
{
	return SetOrToggle(client, args, "bot_stop");
}

public Action Command_Freeze(int client, int args)
{
	return SetOrToggle(client, args, "bot_freeze");
}

public Action Command_Walk(int client, int args)
{
	return SetOrToggle(client, args, "bot_walk");
}

public Action Command_NoShoot(int client, int args)
{
	return SetOrToggle(client, args, "bot_dont_shoot");
}

public Action Command_Quota(int client, int args)
{
	if (args < 1)
	{
		ReplyToCommand(client, "[BOTS] Usage: sm_bot_quota <n>  (now: %d)", GetCvarInt("bot_quota", -1));
		return Plugin_Handled;
	}

	char arg[8];
	GetCmdArg(1, arg, sizeof(arg));
	SetCvar("bot_quota", StringToInt(arg), client);
	return Plugin_Handled;
}

public Action Command_Difficulty(int client, int args)
{
	if (args < 1)
	{
		ReplyToCommand(client, "[BOTS] Usage: sm_bot_difficulty <0..3>  (now: %d)", GetCvarInt("bot_difficulty", -1));
		return Plugin_Handled;
	}

	char arg[8];
	GetCmdArg(1, arg, sizeof(arg));
	SetCvar("bot_difficulty", StringToInt(arg), client);
	return Plugin_Handled;
}

public Action Command_Place(int client, int args)
{
	PlaceBot(client);
	return Plugin_Handled;
}

public Action Command_Status(int client, int args)
{
	PrintStatus(client);
	return Plugin_Handled;
}

/* --------------------------------------------------------------- helpers */

Action SetOrToggle(int client, int args, const char[] cvarName)
{
	ConVar cv = FindConVar(cvarName);
	if (cv == null)
	{
		ReplyToCommand(client, "[BOTS] cvar %s not found.", cvarName);
		return Plugin_Handled;
	}

	int value;
	if (args >= 1)
	{
		char arg[8];
		GetCmdArg(1, arg, sizeof(arg));
		value = StringToInt(arg) ? 1 : 0;
	}
	else
	{
		value = cv.BoolValue ? 0 : 1;
	}

	SetConVarInt(cv, value);
	ReplyToCommand(client, "[BOTS] %s = %d", cvarName, value);
	return Plugin_Handled;
}

void SetCvar(const char[] name, int value, int client)
{
	ConVar cv = FindConVar(name);
	if (cv == null)
	{
		ReplyToCommand(client, "[BOTS] cvar %s not found.", name);
		return;
	}

	SetConVarInt(cv, value);
	ReplyToCommand(client, "[BOTS] %s = %d", name, value);
}

void ToggleCvar(const char[] name, int client)
{
	ConVar cv = FindConVar(name);
	if (cv == null)
	{
		ReplyToCommand(client, "[BOTS] cvar %s not found.", name);
		return;
	}

	int value = cv.BoolValue ? 0 : 1;
	SetConVarInt(cv, value);
	ReplyToCommand(client, "[BOTS] %s = %d", name, value);
}

void AddToggleItem(Menu menu, const char[] info, const char[] label, const char[] cvarName)
{
	ConVar cv = FindConVar(cvarName);
	bool on = (cv != null) && cv.BoolValue;

	char text[128];
	FormatEx(text, sizeof(text), "%s: %s", label, on ? "[ON]" : "[OFF]");
	menu.AddItem(info, text);
}

int CountBots()
{
	int count = 0;
	for (int i = 1; i <= MaxClients; i++)
	{
		if (IsClientInGame(i) && IsFakeClient(i))
		{
			count++;
		}
	}
	return count;
}

int GetCvarInt(const char[] name, int fallback)
{
	ConVar cv = FindConVar(name);
	return (cv != null) ? cv.IntValue : fallback;
}

int FindBot(int client)
{
	int team = GetClientTeam(client);
	int fallback = -1;

	for (int i = 1; i <= MaxClients; i++)
	{
		if (!IsClientInGame(i) || !IsFakeClient(i) || !IsPlayerAlive(i))
		{
			continue;
		}

		if (GetClientTeam(i) == team)
		{
			return i;
		}

		if (fallback == -1)
		{
			fallback = i;
		}
	}

	return fallback;
}

void PlaceBot(int client)
{
	if (client <= 0 || !IsClientInGame(client) || !IsPlayerAlive(client))
	{
		ReplyToCommand(client, "[BOTS] Only a living player can place bots.");
		return;
	}

	int bot = FindBot(client);
	if (bot == -1)
	{
		ReplyToCommand(client, "[BOTS] No living bots to place.");
		return;
	}

	float origin[3], angles[3], fwd[3], pos[3], botAngles[3];
	GetClientAbsOrigin(client, origin);
	GetClientEyeAngles(client, angles);
	GetAngleVectors(angles, fwd, NULL_VECTOR, NULL_VECTOR);

	pos[0] = origin[0] + fwd[0] * 80.0;
	pos[1] = origin[1] + fwd[1] * 80.0;
	pos[2] = origin[2] + 8.0;

	botAngles[0] = 0.0;
	botAngles[1] = angles[1] + 180.0;
	botAngles[2] = 0.0;

	TeleportEntity(bot, pos, botAngles, NULL_VECTOR);
	ReplyToCommand(client, "[BOTS] Bot moved in front of you.");
}

void PrintStatus(int client)
{
	ReplyToCommand(client,
		"[BOTS] bots=%d | quota=%d | skill=%d | crouch=%d | stop=%d | freeze=%d | walk=%d | dont_shoot=%d",
		CountBots(),
		GetCvarInt("bot_quota", -1),
		GetCvarInt("bot_difficulty", -1),
		GetCvarInt("bot_crouch", -1),
		GetCvarInt("bot_stop", -1),
		GetCvarInt("bot_freeze", -1),
		GetCvarInt("bot_walk", -1),
		GetCvarInt("bot_dont_shoot", -1));
}
