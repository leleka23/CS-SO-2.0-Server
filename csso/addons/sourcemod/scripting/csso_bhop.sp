/**
 * CS:SO Bunnyhop
 *
 * Auto bunnyhop for Source Offensive 2.0: hold SPACE to keep jumping.
 *
 * The mod itself ships CS:GO-style cvars:
 *   sv_autobunnyhopping    - re-jump while holding jump
 *   sv_enablebunnyhopping  - allow exceeding max running speed
 *
 * This plugin enables them (and restores the old values on unload), keeps them
 * applied after gamemode configs are executed, and can fall back to a manual
 * re-jump implementation if sv_autobunnyhopping is missing or disabled.
 *
 * Commands (admin, generic flag):
 *   sm_bhop         - toggle bhop on/off
 *   sm_bhop_on      - enable
 *   sm_bhop_off     - disable
 *   sm_bhop_status  - show current state
 */

#pragma semicolon 1
#pragma newdecls required

#include <sourcemod>
#include <sdktools>

#define PLUGIN_VERSION "1.0.0"

ConVar g_cvEnabled;
ConVar g_cvManual;
ConVar g_cvNoSpeedCap;

bool g_bManualActive;
bool g_bSaved;
int  g_iOldAuto = -1;
int  g_iOldSpeedCap = -1;

public Plugin myinfo =
{
	name        = "CS:SO Bunnyhop",
	author      = "opencode",
	description = "Auto bunnyhop for Source Offensive 2.0",
	version     = PLUGIN_VERSION,
	url         = ""
};

public void OnPluginStart()
{
	g_cvEnabled = CreateConVar("sm_bhop_enabled", "1",
		"Enable auto bunnyhop (1/0)", FCVAR_NOTIFY, true, 0.0, true, 1.0);
	g_cvManual = CreateConVar("sm_bhop_manual", "0",
		"Use manual re-jump instead of sv_autobunnyhopping (1/0)", FCVAR_NONE, true, 0.0, true, 1.0);
	g_cvNoSpeedCap = CreateConVar("sm_bhop_nospeedcap", "1",
		"Remove the bunnyhop speed cap (sv_enablebunnyhopping 1)", FCVAR_NONE, true, 0.0, true, 1.0);

	HookConVarChange(g_cvEnabled, OnConVarChanged);
	HookConVarChange(g_cvManual, OnConVarChanged);
	HookConVarChange(g_cvNoSpeedCap, OnConVarChanged);

	RegAdminCmd("sm_bhop", Command_Toggle, ADMFLAG_GENERIC, "Toggle auto bunnyhop");
	RegAdminCmd("sm_bhop_on", Command_On, ADMFLAG_GENERIC, "Enable auto bunnyhop");
	RegAdminCmd("sm_bhop_off", Command_Off, ADMFLAG_GENERIC, "Disable auto bunnyhop");
	RegAdminCmd("sm_bhop_status", Command_Status, ADMFLAG_GENERIC, "Show bunnyhop status");

	AutoExecConfig(true, "csso_bhop");

	SaveOldValues();
	Apply();
}

public void OnPluginEnd()
{
	ConVar autoCvar = FindConVar("sv_autobunnyhopping");
	ConVar capCvar = FindConVar("sv_enablebunnyhopping");

	if (autoCvar != null && g_iOldAuto >= 0)
	{
		SetConVarInt(autoCvar, g_iOldAuto);
	}
	if (capCvar != null && g_iOldSpeedCap >= 0)
	{
		SetConVarInt(capCvar, g_iOldSpeedCap);
	}
}

public void OnConfigsExecuted()
{
	/* Gamemode cfgs may reset our cvars, so apply again after they run. */
	Apply();
}

public void OnConVarChanged(ConVar convar, const char[] oldValue, const char[] newValue)
{
	Apply();
}

public Action OnPlayerRunCmd(int client, int &buttons, int &impulse, float vel[3],
	float angles[3], int &weapon, int &subtype, int &cmdnum, int &tickcount,
	int &seed, int mouse[2])
{
	if (!g_bManualActive || !g_cvEnabled.BoolValue)
	{
		return Plugin_Continue;
	}

	if (client <= 0 || client > MaxClients || !IsClientInGame(client) || IsFakeClient(client))
	{
		return Plugin_Continue;
	}

	if (!(buttons & IN_JUMP))
	{
		return Plugin_Continue;
	}

	int flags = GetEntityFlags(client);

	if (flags & FL_INWATER)
	{
		return Plugin_Continue;
	}

	/* Let the real press through only on the ground; in the air release the
	 * key so that the engine registers a fresh press after landing. */
	if (flags & FL_ONGROUND)
	{
		return Plugin_Continue;
	}

	buttons &= ~IN_JUMP;
	return Plugin_Changed;
}

void SaveOldValues()
{
	if (g_bSaved)
	{
		return;
	}

	ConVar autoCvar = FindConVar("sv_autobunnyhopping");
	ConVar capCvar = FindConVar("sv_enablebunnyhopping");

	g_iOldAuto = (autoCvar != null) ? autoCvar.IntValue : -1;
	g_iOldSpeedCap = (capCvar != null) ? capCvar.IntValue : -1;
	g_bSaved = true;
}

void Apply()
{
	ConVar autoCvar = FindConVar("sv_autobunnyhopping");
	ConVar capCvar = FindConVar("sv_enablebunnyhopping");

	bool enabled = g_cvEnabled.BoolValue;
	g_bManualActive = g_cvManual.BoolValue || autoCvar == null;

	if (autoCvar != null)
	{
		SetConVarInt(autoCvar, (enabled && !g_bManualActive) ? 1 : 0);
	}

	if (capCvar != null)
	{
		SetConVarInt(capCvar, (enabled && g_cvNoSpeedCap.BoolValue) ? 1 : 0);
	}
}

void ReplyStatus(int client)
{
	ReplyToCommand(client,
		"[BHOP] %s | engine cvar: %s | manual: %s | speed cap removed: %s",
		g_cvEnabled.BoolValue ? "ON" : "OFF",
		(g_cvManual.BoolValue || FindConVar("sv_autobunnyhopping") == null) ? "not used" : "used",
		g_bManualActive ? "yes" : "no",
		g_cvNoSpeedCap.BoolValue ? "yes" : "no");
}

public Action Command_Toggle(int client, int args)
{
	SetConVarInt(g_cvEnabled, g_cvEnabled.BoolValue ? 0 : 1);
	Apply();
	ReplyStatus(client);
	return Plugin_Handled;
}

public Action Command_On(int client, int args)
{
	SetConVarInt(g_cvEnabled, 1);
	Apply();
	ReplyStatus(client);
	return Plugin_Handled;
}

public Action Command_Off(int client, int args)
{
	SetConVarInt(g_cvEnabled, 0);
	Apply();
	ReplyStatus(client);
	return Plugin_Handled;
}

public Action Command_Status(int client, int args)
{
	ReplyStatus(client);
	return Plugin_Handled;
}

