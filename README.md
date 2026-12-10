# GURPS: Better Rolls

Roll dialogs and chat cards for the [GURPS Game Aid](https://github.com/crnormand/gurps).

## Requirements

- Foundry VTT v13 or later (verified on v14)
- The GURPS Game Aid system, 0.18.27 or later

## Installation

In Foundry's **Install Module** window, search for *GURPS: Better Rolls*, or paste this manifest URL:

```
https://github.com/KelleRat/gurps-better-rolls/releases/latest/download/module.json
```

## Features

- **Combat tab:** the Modern sheet's Combat tab has its own layout: weapons grouped with their modes, and a one-hand/two-hand switch. The NPC/mini sheet's attack tables get the same buttons.
- **Attack dialog:** pick this attack's modifiers before rolling:
  - maneuvers, Deceptive Attack, Aim, hit locations, range to the target, Rapid Strike and techniques;
  - extra effort (Mighty Blow, Heroic Charge, Flurry of Blows …);
  - the Effect Modifiers the system will add.

  On a hit, damage is rolled straight away.
- **Defense, skill and damage dialogs:**
  - Dodge, Parry and Block with Retreat and the other defense options;
  - skills, spells, attributes and senses with task difficulty and time spent;
  - Basic Thrust and Swing with damage type and modifiers.
- **Modifier Bucket:** each dialog ignores the bucket unless you tick it in.
- **Chat cards:** an attack and its damage post as one card. The damage can still be dragged onto tokens and applied as usual.
- **Critical tables:** a critical hit or miss rolls on a RollTable the GM chooses (see below).
- **OTF links in chat** (`[DX]`, `[Sk:Stealth]`, `[M:Broadsword]` …) open the same dialogs. Alt+click keeps the system's own behavior.
- **Martial Arts options:**
  - **Feint:** players see a miss, and the GM gets a secret roll.
  - **Defensive Attack:** +1 Parry/Block until your next turn.
  - **Defensive Grip:** a per-weapon toggle.
  - **Weapon Master:** applied per weapon.
- **Hidden roll details (optional):** players see only the outcome of other characters' rolls.

Alt+click on any roll button rolls the system's usual way.

## Critical tables

The module includes no critical table text. To have critical hits and misses roll on tables:

1. Make RollTables in your world, with formula `3d6` and one result per range, from your own copy of the Basic Set (B556–557).
2. Choose them in **Game Settings → GURPS: Better Rolls → Critical Tables**. There are four slots:
   - Critical Hit
   - Critical Head Blow (skull, face, eye)
   - Critical Miss
   - Unarmed Critical Miss

   An empty Head Blow slot uses the Critical Hit table, and an empty Unarmed slot uses the Critical Miss table.

With no table chosen, the card just says *Critical Hit* or *Critical Miss*. Players roll their own criticals, so a table kept in a compendium must be visible to them.

## Settings

Under **Game Settings → GURPS: Better Rolls**:

- the alternative Combat tab;
- each dialog (attack, defense, skill, OTF links), on or off per user;
- blind sense rolls;
- hidden roll details;
- the Modifier Bucket tick;
- **Critical Tables** (GM only).

## License

The code is released under the MIT License (see `LICENSE.txt`).

GURPS is a trademark of Steve Jackson Games, and its rules and art are copyrighted by Steve Jackson Games. All rights are reserved by Steve Jackson Games. This module is not official and is not endorsed by Steve Jackson Games. It is released for free distribution, and not for resale, under the permissions granted in the [Steve Jackson Games Online Policy](https://www.sjgames.com/general/online_policy.html). It does not reproduce the text of any GURPS publication; rules are referred to by page (for example B556), so you need your own books to look them up.

`templates/acp-attack-table.hbs` is based on a template of the GURPS Game Aid (MIT License, © 2020 Foundry Network). See `LICENSE.txt`.
