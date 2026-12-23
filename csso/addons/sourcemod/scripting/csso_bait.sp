/**
 * CS:SO Bait — приманка для читеров
 *
 * Серверная логика, клиент игрока не трогается.
 *
 * Что делает:
 *   1. Админ командой sm_bait ставит "фейкового игрока" в точку прицела.
 *      Это обычная серверная сущность prop_dynamic с моделью игрока.
 *      Флаг EF_NODRAW скрывает модель от обычных клиентов, но сущность
 *      остаётся в сети: у неё есть модель, bbox-хитбоксы, позиция,
 *      здоровье и команда. ESP чита, который рисует сущности по модели,
 *      её видит.
 *   2. Сервер ловит три вида взаимодействия:
 *      - выстрел по приманке (SDKHooks OnTakeDamage);
 *      - наведение на приманку (угол взгляда, непрерывно N секунд);
 *      - движение прямо к приманке (скорость + направление, N секунд).
 *      По умолчанию наведение и ходьба считаются только когда приманка
 *      НЕ видна игроку (её закрывает геометрия), потому что честный игрок
 *      не может знать, что там стоит фигура.
 *   3. Каждое срабатывание пишется в лог addons/sourcemod/logs/csso_bait_caught.log
 *      и короткой строкой в чат админам.
 *   4. Реакция задаётся конфигом: только лог / кик / бан / slay.
 *
 * Команды (ADMFLAG_GENERIC):
 *   sm_bait [метка]   — поставить приманку туда, куда смотрит админ
 *   sm_bait_remove    — убрать все приманки
 *   sm_bait_list      — список пойманных
 *
 * Конфиг: cfg/sourcemod/csso_bait.cfg
 */

#pragma semicolon 1
#pragma newdecls required

#include <sourcemod>
#include <sdktools>
#include <sdkhooks>

#define PLUGIN_VERSION "1.0.0"

// Больше приманок одновременно не нужно, иначе они мешают игре.
#define MAX_BAITS 4

// Флаг EF_NODRAW (0x020): клиент не рисует модель, сеть при этом работает.
#define EF_NODRAW 0x020

// Сколько секунд между двумя записями об одном и том же игроке.
#define FLAG_COOLDOWN 20.0

ConVar g_cvEnabled;      // приманка вообще включена
ConVar g_cvReaction;     // 0 = лог, 1 = кик, 2 = бан, 3 = slay
ConVar g_cvHits;         // попаданий до реакции
ConVar g_cvAimRadius;    // радиус (дистанция) проверки наведения
ConVar g_cvAimAngle;     // угол в градусах
ConVar g_cvAimTime;      // сколько секунд держать наведение
ConVar g_cvWalkRadius;   // радиус проверки "идёт к приманке"
ConVar g_cvWalkTime;     // сколько секунд идти к приманке
ConVar g_cvNoVis;        // считать только то, что игрок не видит
ConVar g_cvChat;         // писать ли в чат админам
ConVar g_cvBanMinutes;   // 0 = бан навсегда
ConVar g_cvMax;          // максимум приманок
ConVar g_cvLife;         // время жизни приманки, 0 = до снятия
ConVar g_cvModel;        // "" или "auto" = модель по команде админа

// Данные приманок
int   g_iBait[MAX_BAITS];          // индекс сущности
int   g_iBaitCount;
char  g_sBaitLabel[MAX_BAITS][64];  // метка для лога
float g_fBaitPos[MAX_BAITS][3];     // центр фигуры
float g_fBaitBorn[MAX_BAITS];       // время постановки

// Данные игроков
float g_fAimSince[MAXPLAYERS + 1];   // когда начал непрерывно целиться (0 = нет)
float g_fWalkSince[MAXPLAYERS + 1];  // когда начал непрерывно идти к приманке
int   g_iHits[MAXPLAYERS + 1];       // попаданий по приманке
float g_fLastFlag[MAXPLAYERS + 1];   // время последней записи

Handle g_hTimer;                     // таймер проверок (0.25 с)
ArrayList g_Caught;                  // пойманные игроки

public Plugin myinfo =
{
	name        = "CS:SO Bait",
	author      = "opencode",
	description = "Приманка для читеров: фейковый игрок, невидимый клиентам",
	version     = PLUGIN_VERSION,
	url         = ""
};

public void OnPluginStart()
{
	g_cvEnabled    = CreateConVar("sm_bait_enabled", "1",
		"Включить приманку (1/0)", FCVAR_NOTIFY, true, 0.0, true, 1.0);
	g_cvReaction   = CreateConVar("sm_bait_reaction", "0",
		"Реакция на читера: 0 = только лог, 1 = кик, 2 = бан, 3 = slay",
		FCVAR_NOTIFY, true, 0.0, true, 3.0);
	g_cvHits       = CreateConVar("sm_bait_hits", "2",
		"Сколько попаданий по приманке до реакции", FCVAR_NONE, true, 1.0, true, 50.0);
	g_cvAimRadius  = CreateConVar("sm_bait_aim_radius", "1200.0",
		"Радиус проверки наведения, юниты", FCVAR_NONE, true, 100.0, true, 5000.0);
	g_cvAimAngle   = CreateConVar("sm_bait_aim_angle", "6.0",
		"Угол наведения, градусы", FCVAR_NONE, true, 1.0, true, 30.0);
	g_cvAimTime    = CreateConVar("sm_bait_aim_time", "2.5",
		"Сколько секунд держать наведение для срабатывания", FCVAR_NONE, true, 0.5, true, 30.0);
	g_cvWalkRadius = CreateConVar("sm_bait_walk_radius", "250.0",
		"Радиус проверки ходьбы к приманке, юниты", FCVAR_NONE, true, 50.0, true, 1000.0);
	g_cvWalkTime   = CreateConVar("sm_bait_walk_time", "1.5",
		"Сколько секунд идти прямо к приманке для срабатывания", FCVAR_NONE, true, 0.5, true, 30.0);
	g_cvNoVis      = CreateConVar("sm_bait_novis", "1",
		"Считать только те действия, где приманку не видно (1/0)", FCVAR_NONE, true, 0.0, true, 1.0);
	g_cvChat       = CreateConVar("sm_bait_chat", "1",
		"Писать о срабатывании в чат админам (1/0)", FCVAR_NONE, true, 0.0, true, 1.0);
	g_cvBanMinutes = CreateConVar("sm_bait_ban_minutes", "0",
		"Бан на N минут, 0 = навсегда", FCVAR_NONE, true, 0.0, true, 525600.0);
	g_cvMax        = CreateConVar("sm_bait_max", "3",
		"Сколько приманок можно ставить одновременно", FCVAR_NONE, true, 1.0, true, float(MAX_BAITS));
	g_cvLife       = CreateConVar("sm_bait_life", "300.0",
		"Время жизни приманки в секундах, 0 = до снятия", FCVAR_NONE, true, 0.0, true, 3600.0);
	g_cvModel      = CreateConVar("sm_bait_model", "",
		"Модель приманки, пусто или auto = модель по команде админа", FCVAR_NONE);

	AutoExecConfig(true, "csso_bait");

	RegAdminCmd("sm_bait", Command_Bait, ADMFLAG_GENERIC, "Поставить приманку в точку прицела");
	RegAdminCmd("sm_bait_remove", Command_Remove, ADMFLAG_GENERIC, "Убрать все приманки");
	RegAdminCmd("sm_bait_clear", Command_Remove, ADMFLAG_GENERIC, "Убрать все приманки");
	RegAdminCmd("sm_bait_list", Command_List, ADMFLAG_GENERIC, "Список пойманных игроков");

	g_Caught = new ArrayList(ByteCountToCells(300));
}

public void OnPluginEnd()
{
	for (int i = g_iBaitCount - 1; i >= 0; i--)
	{
		RemoveBaitAt(i);
	}
}

public void OnMapStart()
{
	g_iBaitCount = 0;
	ClearPlayerState();
}

public void OnMapEnd()
{
	for (int i = g_iBaitCount - 1; i >= 0; i--)
	{
		RemoveBaitAt(i);
	}
}

public void OnClientDisconnect(int client)
{
	g_fAimSince[client] = 0.0;
	g_fWalkSince[client] = 0.0;
	g_iHits[client] = 0;
	g_fLastFlag[client] = 0.0;
}

/* ------------------------------------------------------------- команды */

public Action Command_Bait(int client, int args)
{
	if (!g_cvEnabled.BoolValue)
	{
		ReplyToCommand(client, "[BAIT] Приманка выключена (sm_bait_enabled 0).");
		return Plugin_Handled;
	}

	if (client <= 0 || !IsClientInGame(client))
	{
		ReplyToCommand(client, "[BAIT] Приманку ставит только игрок на сервере.");
		return Plugin_Handled;
	}

	float pos[3];
	if (!GetAimPosition(client, pos))
	{
		ReplyToCommand(client, "[BAIT] Не вижу точку перед вами. Смотрите на пол или стену.");
		return Plugin_Handled;
	}

	char label[64] = "приманка";
	if (args >= 1)
	{
		GetCmdArgString(label, sizeof(label));
		StripQuotes(label);
		TrimString(label);
		if (label[0] == '\0')
		{
			strcopy(label, sizeof(label), "приманка");
		}
	}

	int ent = SpawnBait(client, pos, label);
	if (ent == -1)
	{
		ReplyToCommand(client, "[BAIT] Не удалось создать приманку. Смотрите лог ошибок SourceMod.");
		return Plugin_Handled;
	}

	ReplyToCommand(client, "[BAIT] Приманка \"%s\" поставлена. Всего: %d.", label, g_iBaitCount);
	return Plugin_Handled;
}

public Action Command_Remove(int client, int args)
{
	int count = g_iBaitCount;

	for (int i = g_iBaitCount - 1; i >= 0; i--)
	{
		RemoveBaitAt(i);
	}

	ReplyToCommand(client, "[BAIT] Убрано приманок: %d.", count);
	return Plugin_Handled;
}

public Action Command_List(int client, int args)
{
	int total = g_Caught.Length;
	if (total == 0)
	{
		ReplyToCommand(client, "[BAIT] Пока никого не поймали.");
		return Plugin_Handled;
	}

	ReplyToCommand(client, "[BAIT] Поймано: %d. Последние записи:", total);

	int start = (total > 10) ? total - 10 : 0;
	char line[300];
	for (int i = start; i < total; i++)
	{
		g_Caught.GetString(i, line, sizeof(line));
		ReplyToCommand(client, "  %s", line);
	}

	ReplyToCommand(client, "[BAIT] Полный список: addons/sourcemod/logs/csso_bait_caught.log");
	return Plugin_Handled;
}

/* ----------------------------------------------------------- приманка */

// Ставит приманку. Возвращает индекс сущности или -1.
int SpawnBait(int client, const float pos[3], const char[] label)
{
	int maxBaits = g_cvMax.IntValue;

	// Освобождаем место: убираем самую старую приманку.
	while (g_iBaitCount >= maxBaits)
	{
		RemoveBaitAt(0);
	}

	char model[128];
	g_cvModel.GetString(model, sizeof(model));

	if (model[0] == '\0' || StrEqual(model, "auto", false))
	{
		strcopy(model, sizeof(model),
			(GetClientTeam(client) == 2) ? "models/player/t_phoenix.mdl" : "models/player/ct_urban.mdl");
	}

	int ent = CreateEntityByName("prop_dynamic_override");
	if (ent == -1)
	{
		return -1;
	}

	// solid 2 = SOLID_BBOX: по приманке проходят трассы пуль, значит
	// работает OnTakeDamage. Хитбоксы модели при этом не нужны.
	DispatchKeyValue(ent, "model", model);
	DispatchKeyValue(ent, "solid", "2");
	DispatchKeyValue(ent, "disableshadows", "1");
	DispatchKeyValue(ent, "targetname", "csso_bait");

	if (!DispatchSpawn(ent))
	{
		RemoveEntity(ent);
		return -1;
	}

	SetEntityModel(ent, model);

	// Разворачиваем фигуру лицом к админу.
	float viewAngles[3], baitAngles[3];
	GetClientEyeAngles(client, viewAngles);
	baitAngles[0] = 0.0;
	baitAngles[1] = viewAngles[1] + 180.0;
	baitAngles[2] = 0.0;

	TeleportEntity(ent, pos, baitAngles, NULL_VECTOR);

	// Приманка должна принимать урон, но не умирать: урон мы гасим в хуке.
	SetEntProp(ent, Prop_Data, "m_takedamage", 2);
	SetEntProp(ent, Prop_Data, "m_iHealth", 1000);
	SetEntProp(ent, Prop_Data, "m_iMaxHealth", 1000);
	SetEntProp(ent, Prop_Send, "m_iTeamNum", GetClientTeam(client));

	// Главный флаг: клиент модель не рисует, сеть и трассы работают.
	SetEntProp(ent, Prop_Send, "m_fEffects", GetEntProp(ent, Prop_Send, "m_fEffects") | EF_NODRAW);

	SDKHook(ent, SDKHook_OnTakeDamage, Hook_OnTakeDamage);

	int idx = g_iBaitCount;
	g_iBait[idx] = ent;
	strcopy(g_sBaitLabel[idx], 64, label);
	g_fBaitPos[idx][0] = pos[0];
	g_fBaitPos[idx][1] = pos[1];
	g_fBaitPos[idx][2] = pos[2] + 40.0; // центр фигуры, а не ноги
	g_fBaitBorn[idx] = GetGameTime();
	g_iBaitCount++;

	StartCheckTimer();
	return ent;
}

void RemoveBaitAt(int idx)
{
	if (idx < 0 || idx >= g_iBaitCount)
	{
		return;
	}

	int ent = g_iBait[idx];
	if (ent > MaxClients && IsValidEntity(ent))
	{
		RemoveEntity(ent);
	}

	for (int i = idx; i < g_iBaitCount - 1; i++)
	{
		g_iBait[i] = g_iBait[i + 1];
		strcopy(g_sBaitLabel[i], 64, g_sBaitLabel[i + 1]);
		g_fBaitPos[i][0] = g_fBaitPos[i + 1][0];
		g_fBaitPos[i][1] = g_fBaitPos[i + 1][1];
		g_fBaitPos[i][2] = g_fBaitPos[i + 1][2];
		g_fBaitBorn[i] = g_fBaitBorn[i + 1];
	}

	g_iBaitCount--;
	g_iBait[g_iBaitCount] = 0;
}

int FindBaitIndex(int ent)
{
	for (int i = 0; i < g_iBaitCount; i++)
	{
		if (g_iBait[i] == ent)
		{
			return i;
		}
	}
	return -1;
}

// Точка, куда смотрит админ: трасса до первой стены/пола.
bool GetAimPosition(int client, float pos[3])
{
	float eye[3], angles[3], fwd[3], end[3];

	GetClientEyePosition(client, eye);
	GetClientEyeAngles(client, angles);
	GetAngleVectors(angles, fwd, NULL_VECTOR, NULL_VECTOR);

	for (int i = 0; i < 3; i++)
	{
		end[i] = eye[i] + fwd[i] * 1024.0;
	}

	TR_TraceRayFilter(eye, end, MASK_SOLID, RayType_EndPoint, Filter_IgnoreOne, client);

	if (!TR_DidHit())
	{
		return false;
	}

	TR_GetEndPosition(pos);
	pos[2] += 8.0; // чуть выше поверхности, чтобы не застрять в полу
	return true;
}

/* ---------------------------------------------------------- детекторы */

public Action Hook_OnTakeDamage(int victim, int &attacker, int &inflictor, float &damage, int &damagetype)
{
	int idx = FindBaitIndex(victim);
	if (idx == -1)
	{
		return Plugin_Continue;
	}

	// Приманка не должна ломаться от пуль.
	damage = 0.0;

	if (!IsRealPlayer(attacker) || IsAdminImmune(attacker))
	{
		return Plugin_Handled;
	}

	g_iHits[attacker]++;

	if (g_iHits[attacker] >= g_cvHits.IntValue)
	{
		g_iHits[attacker] = 0;
		ReportSuspicion(attacker, "выстрел в приманку", idx);
	}

	return Plugin_Handled;
}

void StartCheckTimer()
{
	if (g_hTimer == null)
	{
		g_hTimer = CreateTimer(0.25, Timer_Check, _, TIMER_REPEAT);
	}
}

public Action Timer_Check(Handle timer)
{
	if (!g_cvEnabled.BoolValue)
	{
		g_hTimer = null;
		return Plugin_Stop;
	}

	float now = GetGameTime();
	float life = g_cvLife.FloatValue;

	// Убираем мёртвые и просроченные приманки.
	for (int i = g_iBaitCount - 1; i >= 0; i--)
	{
		bool remove = !IsValidEntity(g_iBait[i]);
		if (!remove && life > 0.0 && (now - g_fBaitBorn[i]) >= life)
		{
			remove = true;
		}
		if (remove)
		{
			RemoveBaitAt(i);
		}
	}

	if (g_iBaitCount == 0)
	{
		g_hTimer = null;
		return Plugin_Stop;
	}

	for (int client = 1; client <= MaxClients; client++)
	{
		if (!IsRealPlayer(client) || IsAdminImmune(client))
		{
			g_fAimSince[client] = 0.0;
			g_fWalkSince[client] = 0.0;
			continue;
		}

		bool aiming = false;
		bool walking = false;
		int baitUsed = -1;

		float eye[3], angles[3], fwd[3], origin[3], vel[3];

		GetClientEyePosition(client, eye);
		GetClientEyeAngles(client, angles);
		GetAngleVectors(angles, fwd, NULL_VECTOR, NULL_VECTOR);
		GetClientAbsOrigin(client, origin);
		GetEntPropVector(client, Prop_Data, "m_vecVelocity", vel);
		vel[2] = 0.0;

		float speed = GetVectorLength(vel);

		for (int b = 0; b < g_iBaitCount; b++)
		{
			float dist = GetVectorDistance(eye, g_fBaitPos[b]);
			bool visible = IsBaitVisible(client, g_iBait[b]);
			bool countBlind = !g_cvNoVis.BoolValue || !visible;

			// 1) Наведение: луч взгляда почти в центр приманки.
			if (dist <= g_cvAimRadius.FloatValue && countBlind)
			{
				float dir[3];
				SubtractVectors(g_fBaitPos[b], eye, dir);
				NormalizeVector(dir, dir);

				float dot = GetVectorDotProduct(fwd, dir);
				if (dot > 0.0 && RadToDeg(ArcCosine(dot)) <= g_cvAimAngle.FloatValue)
				{
					aiming = true;
					baitUsed = b;
				}
			}

			// 2) Ходьба: игрок идёт прямо на приманку.
			if (speed > 50.0 && dist <= g_cvWalkRadius.FloatValue && countBlind)
			{
				float toBait[3], velDir[3];
				SubtractVectors(g_fBaitPos[b], origin, toBait);
				toBait[2] = 0.0;
				NormalizeVector(toBait, toBait);
				NormalizeVector(vel, velDir);

				if (GetVectorDotProduct(velDir, toBait) > 0.9)
				{
					walking = true;
					if (baitUsed == -1)
					{
						baitUsed = b;
					}
				}
			}
		}

		if (aiming && baitUsed != -1)
		{
			if (g_fAimSince[client] <= 0.0)
			{
				g_fAimSince[client] = now;
			}
			else if ((now - g_fAimSince[client]) >= g_cvAimTime.FloatValue)
			{
				g_fAimSince[client] = 0.0;
				ReportSuspicion(client, "наведение на приманку", baitUsed);
			}
		}
		else
		{
			g_fAimSince[client] = 0.0;
		}

		if (walking && baitUsed != -1)
		{
			if (g_fWalkSince[client] <= 0.0)
			{
				g_fWalkSince[client] = now;
			}
			else if ((now - g_fWalkSince[client]) >= g_cvWalkTime.FloatValue)
			{
				g_fWalkSince[client] = 0.0;
				ReportSuspicion(client, "идёт прямо к приманке", baitUsed);
			}
		}
		else
		{
			g_fWalkSince[client] = 0.0;
		}
	}

	return Plugin_Continue;
}

// Видна ли приманка игроку: трасса от глаз до центра фигуры.
bool IsBaitVisible(int client, int bait)
{
	if (!IsValidEntity(bait))
	{
		return false;
	}

	float eye[3], target[3], origin[3];

	GetClientEyePosition(client, eye);
	GetEntPropVector(bait, Prop_Send, "m_vecOrigin", origin);

	target[0] = origin[0];
	target[1] = origin[1];
	target[2] = origin[2] + 32.0;

	TR_TraceRayFilter(eye, target, MASK_SHOT, RayType_EndPoint, Filter_IgnoreOne, client);

	if (!TR_DidHit())
	{
		return false;
	}

	return TR_GetEntityIndex() == bait;
}

/* ------------------------------------------------------------ реакция */

void ReportSuspicion(int client, const char[] what, int baitIdx)
{
	float now = GetGameTime();

	// Не пишем об одном игроке чаще, чем раз в FLAG_COOLDOWN секунд.
	if (now - g_fLastFlag[client] < FLAG_COOLDOWN && g_fLastFlag[client] > 0.0)
	{
		return;
	}
	g_fLastFlag[client] = now;

	char name[MAX_NAME_LENGTH];
	char steamId[64];
	char ip[32];
	char timeStr[32];

	GetClientName(client, name, sizeof(name));

	if (!GetClientAuthId(client, AuthId_Steam2, steamId, sizeof(steamId)))
	{
		if (!GetClientAuthId(client, AuthId_Steam3, steamId, sizeof(steamId)))
		{
			strcopy(steamId, sizeof(steamId), "без SteamID");
		}
	}

	GetClientIP(client, ip, sizeof(ip), true);
	FormatTime(timeStr, sizeof(timeStr), "%Y-%m-%d %H:%M:%S");

	char label[64] = "приманка";
	if (baitIdx >= 0 && baitIdx < g_iBaitCount)
	{
		strcopy(label, sizeof(label), g_sBaitLabel[baitIdx]);
	}

	// Полная запись в лог.
	LogToFile("csso_bait_caught.log", "[%s] %s | %s | %s | %s | %s",
		timeStr, name, steamId, ip, what, label);

	// Короткая строка в список для sm_bait_list.
	char entry[300];
	FormatEx(entry, sizeof(entry), "[%s] %s | %s | %s | %s", timeStr, name, steamId, ip, what);
	if (g_Caught.Length >= 200)
	{
		g_Caught.Erase(0);
	}
	g_Caught.PushString(entry);

	if (g_cvChat.BoolValue)
	{
		for (int i = 1; i <= MaxClients; i++)
		{
			if (IsClientInGame(i) && !IsFakeClient(i)
				&& CheckCommandAccess(i, "sm_bait_notify", ADMFLAG_GENERIC))
			{
				PrintToChat(i, "[BAIT] %s (%s) — %s", name, steamId, what);
			}
		}
	}

	// Реакция.
	switch (g_cvReaction.IntValue)
	{
		case 1:
		{
			KickClient(client, "Приманка: реакция на невидимого игрока");
		}
		case 2:
		{
			BanClient(client, g_cvBanMinutes.IntValue, BANFLAG_AUTHID,
				"csso_bait: interaction with bait", "Bait", "csso_bait");
		}
		case 3:
		{
			ForcePlayerSuicide(client);
		}
	}
}

/* ------------------------------------------------------------ утилиты */

bool IsRealPlayer(int client)
{
	if (client <= 0 || client > MaxClients)
	{
		return false;
	}
	if (!IsClientInGame(client) || IsFakeClient(client))
	{
		return false;
	}
	if (!IsPlayerAlive(client))
	{
		return false;
	}
	return GetClientTeam(client) > 1;
}

// Админы не считаются читерами: у них есть доступ к командам плагина.
bool IsAdminImmune(int client)
{
	if (client <= 0 || client > MaxClients || !IsClientInGame(client))
	{
		return true;
	}
	return CheckCommandAccess(client, "sm_bait_ignore", ADMFLAG_GENERIC);
}

public bool Filter_IgnoreOne(int entity, int contentsMask, any data)
{
	return entity != data;
}

void ClearPlayerState()
{
	for (int i = 0; i <= MaxClients; i++)
	{
		g_fAimSince[i] = 0.0;
		g_fWalkSince[i] = 0.0;
		g_iHits[i] = 0;
		g_fLastFlag[i] = 0.0;
	}
}
