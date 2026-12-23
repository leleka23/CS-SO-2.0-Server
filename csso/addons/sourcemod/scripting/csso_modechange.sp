/**
 * CS:SO Mode & Map changer
 *
 * Admin menu / commands to switch the game mode (game_type + game_mode) and
 * to change the map, for Source Offensive 2.0.
 *
 * Mode change sets the two engine cvars and reloads the current map, because
 * the mod executes csso\cfg\gamemode_<mode>.cfg only on map load.
 *
 * Commands (admin, changemap flag):
 *   sm_mode               - mode menu
 *   sm_mode <name|type mode> - apply directly (casual, competitive, 2v2,
 *                             armsrace, demolition, deathmatch, training)
 *   sm_map                - map menu (from mapcycle)
 *   sm_map <map>          - change to a map directly
 *   sm_restartmap         - reload current map
 */

#pragma semicolon 1
#pragma newdecls required

#include <sourcemod>
#include <sdktools>

#define PLUGIN_VERSION "1.0.0"
#define MODE_COUNT 7

char g_sModeNames[MODE_COUNT][32] =
{
	"Casual",
	"Competitive 5v5",
	"Competitive 2v2",
	"Arms Race",
	"Demolition",
	"Deathmatch",
	"Training"
};

int g_iModeType[MODE_COUNT] = { 0, 0, 0, 1, 1, 1, 2 };
int g_iModeNum[MODE_COUNT]  = { 0, 1, 2, 0, 1, 2, 0 };

public Plugin myinfo =
{
	name        = "CS:SO Mode & Map changer",
	author      = "opencode",
	description = "Switch game mode and map on Source Offensive 2.0",
	version     = PLUGIN_VERSION,
	url         = ""
};

public void OnPluginStart()
{
	RegAdminCmd("sm_mode", Command_Mode, ADMFLAG_CHANGEMAP, "Change game mode");
	RegAdminCmd("sm_gamemode", Command_Mode, ADMFLAG_CHANGEMAP, "Change game mode");
	RegAdminCmd("sm_map", Command_Map, ADMFLAG_CHANGEMAP, "Change map");
	RegAdminCmd("sm_restartmap", Command_Restart, ADMFLAG_CHANGEMAP, "Restart current map");
}

public Action Command_Mode(int client, int args)
{
	if (args >= 2)
	{
		char arg1[16], arg2[16];
		GetCmdArg(1, arg1, sizeof(arg1));
		GetCmdArg(2, arg2, sizeof(arg2));

		int type = StringToInt(arg1);
		int mode = StringToInt(arg2);

		if (type < 0 || type > 2 || mode < 0 || mode > 2)
		{
			ReplyToCommand(client, "[MODE] Usage: sm_mode <type> <mode>  (type 0..2, mode 0..2)");
			return Plugin_Handled;
		}

		ApplyMode(client, type, mode, "custom");
		return Plugin_Handled;
	}

	if (args >= 1)
	{
		char arg[32];
		GetCmdArg(1, arg, sizeof(arg));

		int index = FindModeByName(arg);
		if (index == -1)
		{
			ReplyToCommand(client, "[MODE] Unknown mode \"%s\". Use sm_mode for the menu.", arg);
			return Plugin_Handled;
		}

		ApplyMode(client, g_iModeType[index], g_iModeNum[index], g_sModeNames[index]);
		return Plugin_Handled;
	}

	if (client == 0)
	{
		PrintModeList();
		return Plugin_Handled;
	}

	Menu menu = new Menu(MenuHandler_Mode);
	menu.SetTitle("Game mode (current: type %d / mode %d)",
		GetConVarIntSafe("game_type", -1), GetConVarIntSafe("game_mode", -1));

	char info[16];
	for (int i = 0; i < MODE_COUNT; i++)
	{
		IntToString(i, info, sizeof(info));
		menu.AddItem(info, g_sModeNames[i]);
	}

	menu.ExitButton = true;
	menu.Display(client, MENU_TIME_FOREVER);
	return Plugin_Handled;
}

public int MenuHandler_Mode(Menu menu, MenuAction action, int param1, int param2)
{
	if (action == MenuAction_Select)
	{
		char info[16];
		menu.GetItem(param2, info, sizeof(info));

		int index = StringToInt(info);
		if (index >= 0 && index < MODE_COUNT)
		{
			ApplyMode(param1, g_iModeType[index], g_iModeNum[index], g_sModeNames[index]);
		}
	}
	else if (action == MenuAction_End)
	{
		delete menu;
	}

	return 0;
}

public Action Command_Map(int client, int args)
{
	if (args >= 1)
	{
		char map[64];
		GetCmdArg(1, map, sizeof(map));
		ChangeMap(client, map);
		return Plugin_Handled;
	}

	if (client == 0)
	{
		PrintMapList();
		return Plugin_Handled;
	}

	Menu menu = new Menu(MenuHandler_Map);
	menu.SetTitle("Change map");

	int serial;
	Handle maps = ReadMapList(INVALID_HANDLE, serial, "default", MAPLIST_FLAG_CLEARARRAY | MAPLIST_FLAG_MAPSFOLDER);
	if (maps != INVALID_HANDLE)
	{
		char map[64];
		int count = GetArraySize(maps);
		for (int i = 0; i < count; i++)
		{
			GetArrayString(maps, i, map, sizeof(map));
			if (map[0] != '\0')
			{
				menu.AddItem(map, map);
			}
		}
		CloseHandle(maps);
	}

	if (menu.ItemCount == 0)
	{
		delete menu;
		ReplyToCommand(client, "[MAP] Map list is empty (check csso/cfg/mapcycle.txt).");
		return Plugin_Handled;
	}

	menu.ExitButton = true;
	menu.Display(client, MENU_TIME_FOREVER);
	return Plugin_Handled;
}

public int MenuHandler_Map(Menu menu, MenuAction action, int param1, int param2)
{
	if (action == MenuAction_Select)
	{
		char map[64];
		menu.GetItem(param2, map, sizeof(map));
		ChangeMap(param1, map);
	}
	else if (action == MenuAction_End)
	{
		delete menu;
	}

	return 0;
}

public Action Command_Restart(int client, int args)
{
	char map[64];
	GetCurrentMap(map, sizeof(map));

	if (map[0] == '\0')
	{
		ReplyToCommand(client, "[MAP] Cannot detect current map.");
		return Plugin_Handled;
	}

	PrintToChatAll("[MAP] Restarting map %s", map);
	ServerCommand("changelevel %s", map);
	return Plugin_Handled;
}

void ApplyMode(int client, int type, int mode, const char[] name)
{
	ConVar gameType = FindConVar("game_type");
	ConVar gameMode = FindConVar("game_mode");

	if (gameType == null || gameMode == null)
	{
		ReplyToCommand(client, "[MODE] game_type / game_mode cvars not found.");
		return;
	}

	SetConVarInt(gameType, type);
	SetConVarInt(gameMode, mode);

	char map[64];
	GetCurrentMap(map, sizeof(map));

	PrintToChatAll("[MODE] Switching to %s (type %d, mode %d), reloading %s",
		name, type, mode, map);
	PrintToServer("[MODE] %s -> game_type %d, game_mode %d, changelevel %s",
		name, type, mode, map);

	ServerCommand("changelevel %s", map);
}

void ChangeMap(int client, const char[] map)
{
	if (!IsMapValid(map))
	{
		ReplyToCommand(client, "[MAP] Unknown map \"%s\" (no such bsp).", map);
		return;
	}

	PrintToChatAll("[MAP] Changing map to %s", map);
	ServerCommand("changelevel %s", map);
}

int FindModeByName(const char[] name)
{
	for (int i = 0; i < MODE_COUNT; i++)
	{
		if (StrContains(g_sModeNames[i], name, false) != -1)
		{
			return i;
		}
	}

	/* Short aliases */
	if (StrEqual(name, "2v2", false))        return 2;
	if (StrEqual(name, "armsrace", false))   return 3;
	if (StrEqual(name, "dm", false))         return 5;
	if (StrEqual(name, "comp", false))       return 1;
	if (StrEqual(name, "comp5", false))      return 1;

	return -1;
}

void PrintModeList()
{
	PrintToServer("[MODE] Available modes:");
	for (int i = 0; i < MODE_COUNT; i++)
	{
		PrintToServer("[MODE]   %-18s game_type %d, game_mode %d",
			g_sModeNames[i], g_iModeType[i], g_iModeNum[i]);
	}
	PrintToServer("[MODE] Usage: sm_mode <name>  or  sm_mode <type> <mode>");
}

void PrintMapList()
{
	int serial;
	Handle maps = ReadMapList(INVALID_HANDLE, serial, "default", MAPLIST_FLAG_CLEARARRAY | MAPLIST_FLAG_MAPSFOLDER);
	if (maps == INVALID_HANDLE)
	{
		PrintToServer("[MAP] Map list is empty.");
		return;
	}

	char map[64];
	int count = GetArraySize(maps);
	PrintToServer("[MAP] Maps (%d):", count);

	for (int i = 0; i < count; i++)
	{
		GetArrayString(maps, i, map, sizeof(map));
		PrintToServer("[MAP]   %s", map);
	}

	CloseHandle(maps);
	PrintToServer("[MAP] Usage: sm_map <map>");
}

int GetConVarIntSafe(const char[] name, int fallback)
{
	ConVar cv = FindConVar(name);
	return (cv != null) ? cv.IntValue : fallback;
}
