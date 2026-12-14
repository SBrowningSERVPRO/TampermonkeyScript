// ==UserScript==
// @name         SERVPRO Office Auto-Fill
// @namespace    http://tampermonkey.net/
// @version      11.04
// @description  Auto-fill internal participant dropdowns (Dash Create Claim page + Job edit modal) based on Office, Estimator, Coordinator and Supervisor
// @author       Samuel Browning (with fixes)
// @match        https://servpro.ngsapps.net/*
// @updateURL    https://github.com/SBrowningSERVPRO/TampermonkeyScript/raw/main/script.user.js
// @downloadURL  https://github.com/SBrowningSERVPRO/TampermonkeyScript/raw/main/script.user.js
// @supportURL   https://github.com/SBrowningSERVPRO/TampermonkeyScript
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '11.04';

    /* =====================================================================
- SECTION 1 — SETTINGS  (page detection, office field, toggles)
- ===================================================================== */

    const SETTINGS = {
        // Office defaults applied on page load when the Office dropdown is still blank.
        // Must be a key of officeConfigs below. Set to null to do nothing until an office is picked.
        defaultOffice: 'SERVPRO of Chesterfield',

        // Fill the external-participant "Not Applicable" defaults (see defaultExternalParticipants).
        // Only fills boxes that are still empty, so anything already chosen is never overwritten.
        applyExternalDefaults: true,

        // Console logging ([Autofill] ...). Turn off once everything is stable.
        debug: true,
    };

    // Pages where the Office/Estimator/Coordinator/Supervisor watcher runs on the main document.
    const CREATE_PAGE_PATTERNS = [
        /\/Job\/ProviderCreateClaim\.aspx/i,   // current Create Claim page
        /CreateJob\.aspx/i,                    // legacy Create Job page
    ];

    // The Office dropdown on the create page (first match wins). Matches by id suffix so the
    // long ctl00_ContentPlaceHolder1_... prefix can change without breaking anything.
    const OFFICE_FIELD_SELECTOR =
        '[id$="DropDown_ProviderOffice"].RadComboBox, [id$="comboBoxOffice"].RadComboBox';

    // How the text shown in the Office dropdown maps to a key in officeConfigs.
    // Matching is case-insensitive "contains", so "SERVPRO of Chesterfield" or just "Chesterfield" both work.
    // Add an alias here if the new system names an office differently.
    const OFFICE_ALIASES = {
        'SERVPRO of Chesterfield': ['chesterfield'],
        'SERVPRO of Chesapeake':   ['chesapeake'],
        'SERVPRO of Arlington':    ['arlington'],
    };

    /* =====================================================================
- SECTION 2 — STAFF ASSIGNMENTS  (this is the part you edit)
- Dropdown entries are always { value: '<employee id>', text: '<Last, First>' }.
- ===================================================================== */

    // ---------- Shared constants ----------
    const NOT_APPLICABLE = { value: '3347',  text: 'Not, Applicable' };
    const MIT_JFC_TL_BURGESS = { value: '66515', text: 'Burgess, Cristine' };
    const DIRECT_SALES   = { value: '10803', text: 'Direct, Sales' };
    const TEAM_EXTREME   = { value: '25561', text: 'Team, Extreme' };  // Large Loss supervisor
    const BO_NA          = { value: '3347',  text: 'Not, Applicable' };
    const BO_RECON_ARL   = { value: '179364', text: 'Team, Recon Arlington - Back Office' };

    // ---------- JFC (Coordinator) -> Mit JFC TL ----------
    // Key = the coordinator's employee id. Add a line when a new coordinator is hired.
    const jfcToMitJfcTl = {
        '154121': { value: '216571', text: 'Fisher, Ebony' },     // Luce, Ashlee
        '192726': { value: '216571', text: 'Fisher, Ebony' },     // Oden-McIntyre, Lolita
        '205791': { value: '216571', text: 'Fisher, Ebony' },     // Greene, Dawn
        '178596': { value: '216571', text: 'Fisher, Ebony' },     // Hanchey, Katelyn
        '192734': { value: '216571', text: 'Fisher, Ebony' },     // Carden, Valerie
        '214744': { value: '216571', text: 'Fisher, Ebony' },     // Winfree, Tyonna
        '211953': { value: '216571', text: 'Fisher, Ebony' },     // Harrell, Madelyn
        '193188': { value: '220045', text: 'Moore, Joey' },     // Ange, Diane
        '7406':   { value: '220045', text: 'Moore, Joey' },     // Stroud, Kathryn
        '77219':  { value: '220045', text: 'Moore, Joey' },     // Hubbell, Stacey
        '172368': { value: '216571', text: 'Fisher, Ebony' },
        '218021': { value: '216571', text: 'Fisher, Ebony' },
        '217289': { value: '220045', text: 'Moore, Joey' },     // Weaver, Haley

        '6794':   { value: '66515', text: 'Burgess, Cristine' },  // Parker, Sarah
        '191444': { value: '66515', text: 'Burgess, Cristine' },  // Echeverria, Cristal
        '211651': { value: '66515', text: 'Burgess, Cristine' },  // Browning, Samuel
        '173722': { value: '66515', text: 'Burgess, Cristine' },  // Jackson, Courtney
        '143694': { value: '66515', text: 'Burgess, Cristine' },  // Mason, Monica
        '173730': { value: '66515', text: 'Burgess, Cristine' },  // Moore, Tracy
        '177870': { value: '66515', text: 'Burgess, Cristine' },  // Riaz, Saud
        '168201': { value: '66515', text: 'Burgess, Cristine' },
        '219295': { value: '66515', text: 'Burgess, Cristine' },  // Browning, Jack
        '220528': { value: '66515', text: 'Burgess, Cristine' },  // Turcotte, April
    };

    // ---------- Coordinator overrides ----------
    // Some Coordinators are picked directly with no Estimator. For these, Estimator is forced
    // to Not Applicable.
    //
    // Optional per-entry fields:
    //   supervisor            - Supervisor to set (default: Not Applicable)
    //   mitJfcTl              - Mit JFC TL to set (default: Burgess, Cristine)
    //   office                - home office whose defaults fill the remaining internal fields;
    //                           null = leave those fields alone
    //   onlyWithoutEstimator  - only fire when Estimator is blank / Not Applicable. Needed for
    //                           coordinators who are ALSO an estimator's normal JFC, so picking
    //                           that estimator doesn't get wiped by the override.
    const coordinatorOverrideDatabase = {
        '154577': { name: 'Harrison, Anna',     office: 'SERVPRO of Chesterfield' },
        '217422': { name: 'Green, Dominique',   office: 'SERVPRO of Arlington' },
        '219645': { name: 'Bland, Kennedy',     office: 'SERVPRO of Chesapeake' },

        // Direct Sales jobs coordinated by Lolita (no estimator).
        // Lolita is also Lucas, Teddy's JFC, hence onlyWithoutEstimator.
        '192726': {
            name: 'Oden-McIntyre, Lolita',
            office: null,
            supervisor: DIRECT_SALES,
            mitJfcTl: jfcToMitJfcTl['192726'], // Fisher, Ebony
            onlyWithoutEstimator: true,
        },
    };

    // ---------- Supervisor triggers ----------
    // Picking one of these Supervisors (with no Estimator) runs the linked coordinator override,
    // which also fills in the Coordinator itself. Estimators whose own supervisor is Direct Sales
    // (e.g. Morgan, Bobby) are unaffected because this only fires with no Estimator.
    const supervisorOverrideTriggers = {
        [DIRECT_SALES.value]: '192726', // Direct, Sales -> Oden-McIntyre, Lolita
    };

    // ---------- Estimators ----------
    // Key = estimator employee id. Verified against Teams List dated 10.30.2026
    //   supervisor  - Supervisor dropdown
    //   jfc         - Coordinator dropdown (also drives Mit JFC TL through jfcToMitJfcTl)
    //   office      - key of officeConfigs; supplies every other internal field
    //   backOffice  - optional; overrides the office's default Back Office Team
    const estimatorDatabase = {
        // ===== CHESTERFIELD =====
        // Team One (Phil Griffith)
        '2071':   { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '154121', text: 'Luce, Ashlee' }, office: 'SERVPRO of Chesterfield' },        // Crenshaw, Justin
        '80083':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '154121', text: 'Luce, Ashlee' }, office: 'SERVPRO of Chesterfield' },        // McClellan, Hampton
        '11138':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '191444', text: 'Echeverria, Cristal' }, office: 'SERVPRO of Chesterfield' }, // Slaasted, Evan
        '2058':   { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '220528', text: 'Turcotte, April' }, office: 'SERVPRO of Chesterfield' },     // Ballas, Justin
        '28458':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '205791', text: 'Greene, Dawn' }, office: 'SERVPRO of Chesterfield' },        // Snyder, Matthew
        '80068':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '178596', text: 'Hanchey, Katelyn' }, office: 'SERVPRO of Chesterfield' },    // Bahen, Nathan

        // Team Three (Matthew Harding)
        '24446':  { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '178596', text: 'Hanchey, Katelyn' }, office: 'SERVPRO of Chesterfield' },  // Fuentes-Bonilla, Nancy
        '20779':  { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '178596', text: 'Hanchey, Katelyn' }, office: 'SERVPRO of Chesterfield' },  // Fleming, Chris
        '115061': { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '6794', text: 'Parker, Sarah' }, office: 'SERVPRO of Chesterfield' },       // Padilla, Paola
        '115064': { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '211953', text: 'Harrell, Madelyn' }, office: 'SERVPRO of Chesterfield' },  // Leon Carrasco, Andres
        '145240': { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '211953', text: 'Harrell, Madelyn' }, office: 'SERVPRO of Chesterfield' },  // Abdullah, Ghazi

        // Contents
        '195592': { supervisor: { value: '192286', text: 'Team, Contents - Chesterfield' }, jfc: { value: '211651', text: 'Browning, Samuel' }, office: 'SERVPRO of Chesterfield' }, // Romano, John
        '17879':  { supervisor: { value: '192286', text: 'Team, Contents - Chesterfield' }, jfc: { value: '211651', text: 'Browning, Samuel' }, office: 'SERVPRO of Chesterfield' }, // Genest, Brian
        '24448':  { supervisor: { value: '192286', text: 'Team, Contents - Chesterfield' }, jfc: { value: '211651', text: 'Browning, Samuel' }, office: 'SERVPRO of Chesterfield' }, // Howell, Laura

        // Direct Sales
        '2099':   { supervisor: { value: '10803', text: 'Direct, Sales' }, jfc: { value: '6794', text: 'Parker, Sarah' }, office: 'SERVPRO of Chesterfield' },     // Morgan, Robert (Bobby)

        // Team Extreme - Large Loss (Thomas Bahen)
        '6597':   { supervisor: TEAM_EXTREME, jfc: { value: '6794', text: 'Parker, Sarah' }, office: 'SERVPRO of Chesterfield' },                              // Cover, David
        '20777':  { supervisor: TEAM_EXTREME, jfc: { value: '6794', text: 'Parker, Sarah' }, office: 'SERVPRO of Chesterfield' },                              // Poole, Tucker
        '80099':  { supervisor: TEAM_EXTREME, jfc: { value: '6794', text: 'Parker, Sarah' }, office: 'SERVPRO of Chesterfield' },                              // York, Brooks
        '81288':  { supervisor: TEAM_EXTREME, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },        // Goldsberry, Andrew
        '212813': { supervisor: TEAM_EXTREME, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },        // Steele, John
        '152318': { supervisor: TEAM_EXTREME, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },        // Pruitt, Dakota
        '141566': { supervisor: TEAM_EXTREME, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },        // Fleenor, Brent

        // Team Rec Chesterfield (Wally Jubber) - Estimators
        '146617': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },     // Aubertin, Donovan
        '213905': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },     // Russell, Mark
        '173424': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },     // Jackson, Malachi
        // Team Rec Chesterfield - Project Managers
        '162998': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },   // Profatylo, Pavlo
        '219510': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },   // Huber, Brian
        '219950': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },   // Ballinger Carlton, Tate
        '158443': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '77219', text: 'Hubbell, Stacey' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },  // Pernell, Jeffrey
        '215701': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '77219', text: 'Hubbell, Stacey' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },  // Ballard, Evan
        '218006': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '77219', text: 'Hubbell, Stacey' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },  // Van De Veerdonk, Dustin
        '219957': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '77219', text: 'Hubbell, Stacey' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },  // Almoney, Bryant
        '220124': { supervisor: { value: '21782', text: 'Team, Rec Chesterfield' }, jfc: { value: '77219', text: 'Hubbell, Stacey' }, office: 'SERVPRO of Chesterfield', backOffice: BO_NA },  // Breckley, Matthew

        // ===== CHESAPEAKE / NEWPORT NEWS =====
        // Team One (Demetrius Perry)
        '146894': { supervisor: { value: '151611', text: 'Chesapeake, Team One' }, jfc: { value: '173730', text: 'Moore, Tracy' }, office: 'SERVPRO of Chesapeake' },     // Clapp, Steven
        '101500': { supervisor: { value: '151611', text: 'Chesapeake, Team One' }, jfc: { value: '143694', text: 'Mason, Monica' }, office: 'SERVPRO of Chesapeake' },    // Williams, Dequan
        '211271': { supervisor: { value: '151611', text: 'Chesapeake, Team One' }, jfc: { value: '205791', text: 'Greene, Dawn' }, office: 'SERVPRO of Chesapeake' },     // Meehan, Charles
        '214356': { supervisor: { value: '151611', text: 'Chesapeake, Team One' }, jfc: { value: '219295', text: 'Browning, Jack' }, office: 'SERVPRO of Chesapeake' },   // Lopez, Christopher

        // Team Two (Kevin Bernard)
        '2061':   { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '173722', text: 'Jackson, Courtney' }, office: 'SERVPRO of Chesapeake' }, // Bernard, Kevin
        '3762':   { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '192734', text: 'Carden, Valerie' }, office: 'SERVPRO of Chesapeake' },   // Proffitt, Matthew
        '173718': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '192734', text: 'Carden, Valerie' }, office: 'SERVPRO of Chesapeake' },   // Luther, Susanne
        '211361': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '143694', text: 'Mason, Monica' }, office: 'SERVPRO of Chesapeake' },     // Price, Brittany
        '173740': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '219295', text: 'Browning, Jack' }, office: 'SERVPRO of Chesapeake' },   // Davis, Sean (team TBD per list)
        '220503': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '173730', text: 'Moore, Tracy' }, office: 'SERVPRO of Chesapeake' },     // Mullen, Craig

        // Contents
        '161878': { supervisor: { value: '86750', text: 'Team, Chesapeake - Contents' }, jfc: { value: '191444', text: 'Echeverria, Cristal' }, office: 'SERVPRO of Chesapeake' }, // Kimbrough, Brandi
        '141154': { supervisor: { value: '86750', text: 'Team, Chesapeake - Contents' }, jfc: { value: '191444', text: 'Echeverria, Cristal' }, office: 'SERVPRO of Chesapeake' }, // Romero, Marian
        '202415': { supervisor: { value: '86750', text: 'Team, Chesapeake - Contents' }, jfc: { value: '191444', text: 'Echeverria, Cristal' }, office: 'SERVPRO of Chesapeake' }, // Borrall, Charles

        // Team Rec Chesapeake (Ray Virgili) - Estimators
        '112796': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Virgili, Raymond
        '119803': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Wood, Stephanie
        '145494': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Grizzle, Lorraine
        '158327': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Mitchell, Kelly
        '218583': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Preston, Jason
        // Team Rec Chesapeake - Project Managers
        '146667': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Lane, Michael
        '143693': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Wilkes, Brittney
        '201275': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Brinn, Timothy
        '207480': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Ketcherside, Max
        '217272': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Bright, William (Blue)
        '218494': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Karanovich, Carly
        '218622': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // De Jesus, Genesis
        '218845': { supervisor: { value: '89266', text: 'Team, Rec Chesapeake' }, jfc: { value: '217289', text: 'Weaver, Haley' }, office: 'SERVPRO of Chesapeake', backOffice: BO_RECON_ARL }, // Weather, Anthony

        // ===== ARLINGTON =====
        // Team Water
        '177893': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '214744', text: 'Winfree, Tyonna' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },                       // Fernandez, Alexis
        '177894': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '214744', text: 'Winfree, Tyonna' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },                       // Khalaf, Qusay
        '193238': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '192726', text: 'Oden-McIntyre, Lolita' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },          // Lucas, Teddy
        // Team Contents
        '214587': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '177870', text: 'Riaz, Saud' }, office: 'SERVPRO of Arlington', backOffice: { value: '179362', text: 'Team, Contents - Arlington' } },        // Hill, Anizja
        '219294': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '177870', text: 'Riaz, Saud' }, office: 'SERVPRO of Arlington', backOffice: { value: '179362', text: 'Team, Contents - Arlington' } },        // Rivera, Edwin

        // Team Rec Arlington (Jeremy McCallister)
        '190914': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },     // Albrich, Al
        '204894': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },     // Guy, Daniel
        '220119': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },     // Vinson, Royce
        '177898': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },   // Sines, Jason
        '216489': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },   // Dunlap, Stephen
        '220118': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },   // Orlowski, Shane
    };

    // ---------- Office-wide defaults ----------
    // Everything that is NOT Estimator / Supervisor / Coordinator. Labels must match the
    // field labels on the page exactly.
    const officeConfigs = {
        'SERVPRO of Chesterfield': {
            'Foreperson':       { value: '3347', text: 'Not, Applicable' },
            'Accounting':       { value: '95680', text: 'Davis, Margaret' },
            'Marketing':        { value: '3347', text: 'Not, Applicable' },
            'Recon PM':         { value: '3347', text: 'Not, Applicable' },
            'Accounts Receivable': { value: '203307', text: 'Eddy, Connie' },
            'Back Office Team': { value: '179363', text: 'Team, Water' },
            'Recon Follow Up':  { value: '193188', text: 'Ange, Diane' },
            'ASM':              { value: '169925', text: 'Campos, Jill' },
            'FNOL':             { value: '206376', text: 'FNOL, Chesterfield' },
            'Dispatch':         { value: '206379', text: 'Dispatch, Chesterfield' },
            'PO':               { value: '206382', text: 'PO, Chesterfield' },
            'Controller':       { value: '155385', text: 'Cleary, Thomas' },
            'SMM':              { value: '118179', text: 'Pasquinelli, Douglas' },
            'Executive':        { value: '206386', text: 'Executive, Team' },
            'Upload Updates':   { value: '206392', text: 'Upload, Updates' },
            'Warehouse Manager':{ value: '27679', text: 'Harvey, Andrew' },
            'Contents PM':      { value: '3347', text: 'Not, Applicable' },
            'Mit JFC TL':       { value: '66515', text: 'Burgess, Cristine' },
        },
        'SERVPRO of Chesapeake': {
            'Foreperson':       { value: '3347', text: 'Not, Applicable' },
            'Accounting':       { value: '140311', text: 'Shippee, Kathryn' },
            'Marketing':        { value: '3347', text: 'Not, Applicable' },
            'Recon PM':         { value: '3347', text: 'Not, Applicable' },
            'Accounts Receivable': { value: '213540', text: 'Ballinger, Walt' },
            'Back Office Team': { value: '179363', text: 'Team, Water' },
            'Recon Follow Up':  { value: '219481', text: 'Follow Up, Rec Chesapeake' },
            'ASM':              { value: '169925', text: 'Campos, Jill' },
            'FNOL':             { value: '206377', text: 'FNOL, Chesapeake' },
            'Dispatch':         { value: '206380', text: 'DISPATCH, CHESAPEAKE' },
            'PO':               { value: '206384', text: 'PO, Chesapeake' },
            'Controller':       { value: '155385', text: 'Cleary, Thomas' },
            'SMM':              { value: '195824', text: 'Eldredge, Robb' },
            'Executive':        { value: '206386', text: 'Executive, Team' },
            'Upload Updates':   { value: '206392', text: 'Upload, Updates' },
            'Warehouse Manager':{ value: '151443', text: 'Kilgore, Clayton' },
            'Contents PM':      { value: '3347', text: 'Not, Applicable' },
            'Mit JFC TL':       { value: '66515', text: 'Burgess, Cristine' },
        },
        'SERVPRO of Arlington': {
            'Foreperson':       { value: '3347', text: 'Not, Applicable' },
            'Accounting':       { value: '177881', text: 'Matta, Sreelakshmi' },
            'Marketing':        { value: '3347', text: 'Not, Applicable' },
            'Recon PM':         { value: '3347', text: 'Not, Applicable' },
            'Accounts Receivable': { value: '213542', text: 'Harrison, Lamiyah' },
            'Recon Follow Up':  { value: '193188', text: 'Ange, Diane' },
            'ASM':              { value: '169925', text: 'Campos, Jill' },
            'FNOL':             { value: '206378', text: 'FNOL, Arlington' },
            'Dispatch':         { value: '206381', text: 'Dispatch, Arlington' },
            'PO':               { value: '206385', text: 'PO, Arlington' },
            'Controller':       { value: '155385', text: 'Cleary, Thomas' },
            'SMM':              { value: '3347', text: 'Not, Applicable' },
            'Executive':        { value: '206386', text: 'Executive, Team' },
            'Upload Updates':   { value: '206392', text: 'Upload, Updates' },
            'Back Office Team': { value: '179363', text: 'Team, Water' },
            'Warehouse Manager':{ value: '3347', text: 'Not, Applicable' },
            'Contents PM':      { value: '3347', text: 'Not, Applicable' },
            'Mit JFC TL':       { value: '66515', text: 'Burgess, Cristine' },
        },
    };

    // ---------- External participants (Create page only) ----------
    // Key = the control's id SUFFIX (the part after "ExternalParticipants_"). The long
    // ctl00_ContentPlaceHolder1_... prefix is matched automatically.
    // Only fills boxes that are still empty.
    //const defaultExternalParticipants = {
        //'SystemCompanyParticipantCombobox_2':     { value: '2169730', text: 'Not Applicable' },
        //'SystemIndividualParticipantCombobox_4':  { value: '8189271', text: 'Applicable, Not' },
        //'SystemCompanyParticipantCombobox_5':     { value: '685334',  text: 'Not Applicable' },
      //  'SystemIndividualParticipantCombobox_9':  { value: '8303624', text: 'Applicable, Not' },
      //  'SystemCompanyParticipantCombobox_24':    { value: '997313',  text: 'not applicable' },
     //   'SystemIndividualParticipantCombobox_33': { value: '3450405', text: 'Applicable, Not' },
   // };

    /* =====================================================================
- SECTION 3 — ENGINE  (no need to edit below this line)
- ===================================================================== */

    const PARTICIPANT_SELECTOR = 'div[id*="EstimatorComboBox"].RadComboBox, div[id*="Estimator"].RadComboBox';
    const SKIP_IN_OFFICE_PASS = ['Estimator', 'Supervisor', 'Coordinator'];

    // True while the Job edit modal is open (changes how external defaults are handled)
    let isEditMode = false;

    function log(...args) { if (SETTINGS.debug) console.log('[Autofill]', ...args); }

    // ---------- Coordinator / supervisor override lookups ----------
    function shouldApplyCoordinatorOverride(coordinatorValue, estimatorValue) {
        const data = coordinatorOverrideDatabase[coordinatorValue];
        if (!data) return false;
        if (data.onlyWithoutEstimator) {
            return !estimatorValue || estimatorValue === NOT_APPLICABLE.value;
        }
        return true;
    }

    function getSupervisorTriggeredCoordinator(supervisorValue, estimatorValue) {
        const coord = supervisorOverrideTriggers[supervisorValue];
        if (!coord) return null;
        if (estimatorValue && estimatorValue !== NOT_APPLICABLE.value) return null;
        return coord;
    }

    // ---------- DOM helpers ----------
    function getParticipantLabel(comboBoxElement) {
        const direct = comboBoxElement.closest('table[style="width: 100%;"]');
        if (direct) {
            const l = direct.querySelector('.DashLabelFontStyle');
            if (l) return l.textContent.trim();
        }
        // Fallback: walk up through enclosing tables until one holds a label
        let t = comboBoxElement.parentElement ? comboBoxElement.parentElement.closest('table') : null;
        while (t) {
            const l = t.querySelector('.DashLabelFontStyle');
            if (l) return l.textContent.trim();
            t = t.parentElement ? t.parentElement.closest('table') : null;
        }
        return null;
    }

    function isCompensationPlanDropdown(comboBoxElement) {
        return (comboBoxElement.id || '').includes('CompensationPlanComboBox');
    }

    function getParticipantDropdowns(context) {
        return Array.from(context.querySelectorAll(PARTICIPANT_SELECTOR))
            .filter(d => !isCompensationPlanDropdown(d));
    }

    function getCurrentDropdownValue(comboBoxElement) {
        const input = comboBoxElement.querySelector('input.rcbInput');
        const hiddenField = comboBoxElement.querySelector('input[type="hidden"][name*="_ClientState"]');
        if (!input || !hiddenField) return null;
        try {
            const cs = JSON.parse(hiddenField.value);
            return { value: cs.value, text: cs.text || input.value };
        } catch (e) {
            return { value: '', text: input.value };
        }
    }

    function isDropdownReady(comboBoxElement) {
        const input = comboBoxElement.querySelector('input.rcbInput');
        const hiddenField = comboBoxElement.querySelector('input[type="hidden"][name*="_ClientState"]');
        if (!input || !hiddenField) return false;
        if (input.disabled || input.readOnly) return false;
        return comboBoxElement.offsetParent !== null;
    }

    function findParticipantDropdownByLabel(context, label) {
        let found = null;
        getParticipantDropdowns(context).forEach(d => { if (getParticipantLabel(d) === label) found = d; });
        return found;
    }

    // Selected value ('' if empty), or null if the dropdown isn't in the DOM yet
    function getComboValue(doc, label) {
        const dd = findParticipantDropdownByLabel(doc, label);
        if (!dd) return null;
        const hf = dd.querySelector('input[type="hidden"][name*="_ClientState"]');
        if (!hf) return null;
        try { return JSON.parse(hf.value).value || ''; }
        catch (e) { return ''; }
    }

    // Office key (a key of officeConfigs) for the Office dropdown: null = no Office field on this
    // document, '' = nothing selected / unrecognised name
    function getSelectedOfficeKey(doc) {
        const dd = doc.querySelector(OFFICE_FIELD_SELECTOR);
        if (!dd) return null;
        const cur = getCurrentDropdownValue(dd);
        const txt = ((cur && cur.text) || '').toLowerCase();
        if (!txt) return '';
        for (const key of Object.keys(OFFICE_ALIASES)) {
            if (OFFICE_ALIASES[key].some(a => txt.includes(a.toLowerCase()))) return key;
        }
        return '';
    }

    function setDropdownValue(comboBoxElement, value, text, retryCount = 0) {
        const maxRetries = 3;
        const retryDelay = 300;

        const input = comboBoxElement.querySelector('input.rcbInput');
        const hiddenField = comboBoxElement.querySelector('input[type="hidden"][name*="_ClientState"]');

        if (!input || !hiddenField || !isDropdownReady(comboBoxElement)) {
            if (retryCount < maxRetries) {
                setTimeout(() => setDropdownValue(comboBoxElement, value, text, retryCount + 1), retryDelay);
            }
            return false;
        }

        input.value = text;
        if (value === '' || text === 'Select') {
            hiddenField.value = JSON.stringify({ logEntries: [], value: '', text: '', enabled: true, checkedIndices: [], checkedItemsTextOverflows: false });
            input.classList.add('rcbEmptyMessage');
        } else {
            hiddenField.value = JSON.stringify({ logEntries: [], value, text, enabled: true, checkedIndices: [], checkedItemsTextOverflows: false });
            input.classList.remove('rcbEmptyMessage');
        }

        input.dispatchEvent(new Event('change', { bubbles: true }));
        hiddenField.dispatchEvent(new Event('change', { bubbles: true }));
        log(`Set ${input.id || input.name} -> ${text}`);
        return true;
    }

    function waitForDropdownsReady(context, callback, timeout = 5000) {
        const startTime = Date.now();
        (function check() {
            const dropdowns = getParticipantDropdowns(context);
            const ready = dropdowns.some(isDropdownReady);
            if (ready || Date.now() - startTime >= timeout) { callback(); return; }
            setTimeout(check, 200);
        })();
    }

    // Marketing is the one office-wide field we never clobber if somebody already chose a real value
    function marketingHasRealValue(dropdown) {
        const cur = getCurrentDropdownValue(dropdown);
        return !!(cur && cur.value && cur.value !== '3347' && cur.text !== 'Select');
    }

    // Fill every office-wide field except those in `skipLabels` from an office config
    function applyOfficeWideFields(context, officeConfig, skipLabels) {
        getParticipantDropdowns(context).forEach(dropdown => {
            const label = getParticipantLabel(dropdown);
            if (!label || skipLabels.includes(label) || !officeConfig[label]) return;
            if (label === 'Marketing' && marketingHasRealValue(dropdown)) {
                log('Preserving Marketing value');
                return;
            }
            const s = officeConfig[label];
            setDropdownValue(dropdown, s.value, s.text);
        });
    }

    // ---------- External participant defaults (only fills empty boxes) ----------
    function setExternalParticipantDefaults() {
        if (!SETTINGS.applyExternalDefaults) return;
        Object.keys(defaultExternalParticipants).forEach(suffix => {
            const element = document.querySelector(`div.RadComboBox[id$="_ExternalParticipants_${suffix}"]`);
            if (!element) return;
            const cur = getCurrentDropdownValue(element);
            if (cur && cur.value) return; // already has something — leave it alone
            const setting = defaultExternalParticipants[suffix];
            setDropdownValue(element, setting.value, setting.text);
        });
    }

    // ---------- Apply: Office ----------
    function applyOfficeConfig(officeName, context = document) {
        const config = officeConfigs[officeName];
        if (!config) return;
        log('Applying office config:', officeName);
        waitForDropdownsReady(context, () => {
            applyOfficeWideFields(context, config, SKIP_IN_OFFICE_PASS);
            if (context === document) setTimeout(setExternalParticipantDefaults, 200);
        });
    }

    // ---------- Apply: Estimator ----------
    function applyEstimatorConfig(estimatorValue, context = document) {
        const estimatorData = estimatorDatabase[estimatorValue];
        if (!estimatorData) { console.warn('[Autofill] Estimator ID not in estimatorDatabase:', estimatorValue); return; }

        waitForDropdownsReady(context, () => {
            const officeConfig = officeConfigs[estimatorData.office];
            const byLabel = (label, fn) => {
                const dd = findParticipantDropdownByLabel(context, label);
                if (dd) fn(dd);
            };

            // Stage 1: Supervisor
            byLabel('Supervisor', dd => {
                if (estimatorData.supervisor) setDropdownValue(dd, estimatorData.supervisor.value, estimatorData.supervisor.text);
            });

            // Stage 2: Coordinator
            setTimeout(() => byLabel('Coordinator', dd => {
                if (estimatorData.jfc) setDropdownValue(dd, estimatorData.jfc.value, estimatorData.jfc.text);
            }), 150);

            // Stage 3: Back Office Team
            setTimeout(() => byLabel('Back Office Team', dd => {
                const bo = estimatorData.backOffice
                    || (officeConfig && officeConfig['Back Office Team'])
                    || NOT_APPLICABLE;
                setDropdownValue(dd, bo.value, bo.text);
            }), 300);

            // Stage 4: Mit JFC TL
            setTimeout(() => byLabel('Mit JFC TL', dd => {
                const mit = estimatorData.jfc && jfcToMitJfcTl[estimatorData.jfc.value];
                if (mit) setDropdownValue(dd, mit.value, mit.text);
                else if (officeConfig && officeConfig['Mit JFC TL']) {
                    const s = officeConfig['Mit JFC TL'];
                    setDropdownValue(dd, s.value, s.text);
                }
            }), 450);

            // Stage 5: Remaining office-wide fields from the estimator's home office.
            // Always runs, so switching estimators across offices re-syncs everything.
            if (officeConfig) {
                setTimeout(() => {
                    applyOfficeWideFields(context, officeConfig,
                        ['Estimator', 'Supervisor', 'Coordinator', 'Back Office Team', 'Mit JFC TL']);
                    if (!isEditMode && context === document) setTimeout(setExternalParticipantDefaults, 200);
                }, 600);
            }
        });
    }

    // ---------- Apply: Coordinator override ----------
    // Estimator -> Not Applicable, Coordinator -> this person, Supervisor / Mit JFC TL from the
    // entry (or N/A / Burgess defaults), and if the entry has an office, every other internal
    // field gets that office's defaults.
    function applyCoordinatorOverride(coordinatorValue, context = document) {
        const overrideData = coordinatorOverrideDatabase[coordinatorValue];
        if (!overrideData) return;

        const supervisor = overrideData.supervisor || NOT_APPLICABLE;
        const mitJfcTl = overrideData.mitJfcTl || MIT_JFC_TL_BURGESS;

        waitForDropdownsReady(context, () => {
            const byLabel = (label, fn) => {
                const dd = findParticipantDropdownByLabel(context, label);
                if (dd) fn(dd);
            };

            // Stage 1: Estimator -> N/A, Coordinator -> this person
            byLabel('Estimator', dd => setDropdownValue(dd, NOT_APPLICABLE.value, NOT_APPLICABLE.text));
            byLabel('Coordinator', dd => {
                const cur = getCurrentDropdownValue(dd);
                if (!cur || cur.value !== coordinatorValue) setDropdownValue(dd, coordinatorValue, overrideData.name);
            });

            // Stage 2: Supervisor
            setTimeout(() => byLabel('Supervisor', dd => setDropdownValue(dd, supervisor.value, supervisor.text)), 150);

            // Stage 3: Mit JFC TL
            setTimeout(() => byLabel('Mit JFC TL', dd => setDropdownValue(dd, mitJfcTl.value, mitJfcTl.text)), 300);

            // Stage 4: Remaining internal fields -> home-office defaults
            setTimeout(() => {
                const officeConfig = overrideData.office ? officeConfigs[overrideData.office] : null;
                if (officeConfig) {
                    applyOfficeWideFields(context, officeConfig, ['Estimator', 'Supervisor', 'Coordinator', 'Mit JFC TL']);
                }
                if (context === document) setTimeout(setExternalParticipantDefaults, 200);
            }, 450);
        });
    }

    // ---------- Watcher (polling) ----------
    // One engine, two modes:
    //   'page'  - the main document (Create Claim / Create Job). Watches Office, Estimator,
    //             Coordinator and Supervisor.
    //   'modal' - the edit modal iframe on Job pages. Watches Estimator, Coordinator, Supervisor.
    // Polling (instead of change-event hooks) is deliberate: Telerik combos don't reliably
    // fire DOM events when an item is picked.

    function isCreatePage() {
        return CREATE_PAGE_PATTERNS.some(re => re.test(window.location.pathname));
    }

    function isJobPage() {
        return /\/Enterprise\/Module\/Job\//i.test(window.location.pathname);
    }

    function startWatcher(mode) {
        const blank = () => ({
            doc: null,          // document being watched
            readyAt: 0,         // when the Estimator dropdown first became ready
            initialized: false, // baseline taken / initial config applied
            lastOffice: '', lastEst: null, lastCoord: null, lastSup: null,
            busyUntil: 0,       // ignore changes caused by our own writes
            resync: false,
        });
        const s = blank();

        function endSession() {
            if (mode === 'modal' && s.doc) log('Edit modal closed');
            Object.assign(s, blank());
            if (mode === 'modal') isEditMode = false;
        }

        function remember(est, coord, sup, office) {
            s.lastEst = est; s.lastCoord = coord; s.lastSup = sup; s.lastOffice = office;
        }

        function runConfig(est, coord) {
            if (coord && shouldApplyCoordinatorOverride(coord, est)) {
                log('Applying coordinator override for', coord);
                applyCoordinatorOverride(coord, s.doc);
            } else if (est) {
                log('Applying estimator config for', est);
                applyEstimatorConfig(est, s.doc);
            } else {
                return false;
            }
            s.busyUntil = Date.now() + 1500; // staged writes take ~600-800ms
            s.resync = true;
            return true;
        }

        function getDoc() {
            if (mode === 'page') return document;

            const modal = document.querySelector('#RadWindowWrapper_ctl00_ContentPlaceHolder1_RadWindow_Common');
            const visible = modal && modal.offsetParent !== null && modal.style.display !== 'none';
            if (!visible) return null;
            const iframe = modal.querySelector('iframe[name="RadWindow_Common"]');
            if (!iframe) return null;
            let doc = null;
            try { doc = iframe.contentDocument || iframe.contentWindow.document; }
            catch (e) { return null; }
            if (!doc || doc.readyState !== 'complete' || !doc.body) return null;
            return doc;
        }

        function tick() {
            try {
                const doc = getDoc();
                if (!doc) { if (s.doc) endSession(); return; }

                // A new document object = a new session, even if the iframe element is reused
                if (doc !== s.doc) {
                    endSession();
                    s.doc = doc;
                    if (mode === 'modal') { isEditMode = true; log('Edit modal document detected — new session'); }
                }

                if (Date.now() < s.busyUntil) return;

                const est = getComboValue(doc, 'Estimator');
                if (est === null) return; // not rendered yet
                const estDropdown = findParticipantDropdownByLabel(doc, 'Estimator');
                if (!estDropdown || !isDropdownReady(estDropdown)) return;

                const coord = getComboValue(doc, 'Coordinator') || '';
                const sup = getComboValue(doc, 'Supervisor') || '';
                const office = mode === 'page' ? (getSelectedOfficeKey(doc) || '') : '';

                // Let the page settle briefly before the first apply
                if (!s.readyAt) { s.readyAt = Date.now(); return; }
                if (Date.now() - s.readyAt < 600) return;

                // After our own writes finish, take a new baseline without re-triggering
                if (s.resync) { remember(est, coord, sup, office); s.resync = false; return; }

                if (!s.initialized) {
                    s.initialized = true;
                    remember(est, coord, sup, office);
                    if (mode === 'page') {
                        const key = office || SETTINGS.defaultOffice;
                        if (key) applyOfficeConfig(key, doc);
                        // Something (e.g. another system) may have pre-filled these — honour them
                        if (est || coord) setTimeout(() => runConfig(est, coord), 500);
                        s.busyUntil = Date.now() + 2500;
                        s.resync = true;
                    } else {
                        runConfig(est, coord);
                    }
                    return;
                }

                // Office changed (page mode): refill office-wide fields, then re-apply the estimator
                // / coordinator logic on top so their specific Back Office / Mit JFC TL values win
                if (mode === 'page' && office && office !== s.lastOffice) {
                    remember(est, coord, sup, office);
                    log('Office changed to', office);
                    applyOfficeConfig(office, doc);
                    if (est || coord) setTimeout(() => runConfig(est, coord), 500);
                    s.busyUntil = Date.now() + 2500;
                    s.resync = true;
                    return;
                }

                // Coordinator changed to a special-case person
                if (coord !== s.lastCoord && coord && shouldApplyCoordinatorOverride(coord, est)) {
                    remember(est, coord, sup, office);
                    runConfig(est, coord);
                    return;
                }

                // Supervisor changed to a trigger (e.g. Direct Sales) with no Estimator
                if (sup !== s.lastSup) {
                    const triggered = getSupervisorTriggeredCoordinator(sup, est);
                    if (triggered) {
                        remember(est, coord, sup, office);
                        log('Supervisor', sup, 'triggered coordinator override for', triggered);
                        runConfig(est, triggered);
                        return;
                    }
                }

                // Estimator changed
                if (est !== s.lastEst && est) {
                    remember(est, coord, sup, office);
                    if (!estimatorDatabase[est]) {
                        console.warn('[Autofill] Estimator ID not in estimatorDatabase:', est);
                        return;
                    }
                    runConfig(est, ''); // estimator change uses estimator logic
                    return;
                }

                remember(est, coord, sup, office);
            } catch (e) {
                console.error('[Autofill] Watcher error:', e);
            }
        }

        log(`Starting ${mode} watcher`);
        setInterval(tick, 500);
    }

    // ---------- Console helpers ----------
    // From the browser console:  ServproAutofill.dump()                 current Office + every participant
    //                            ServproAutofill.list('Office')         load & print the Office options
    //                            ServproAutofill.list('Estimator')      load & print a dropdown's options
    //                                                                   (also flags database IDs not in the list)
    function dump() {
        const rows = [];
        const office = document.querySelector(OFFICE_FIELD_SELECTOR);
        if (office) { const c = getCurrentDropdownValue(office); rows.push({ field: 'Office', value: c.value, text: c.text }); }
        getParticipantDropdowns(document).forEach(d => {
            const c = getCurrentDropdownValue(d) || {};
            rows.push({ field: getParticipantLabel(d), value: c.value, text: c.text });
        });
        console.table(rows);
        return rows;
    }

    async function list(target) {
        const dd = target === 'Office'
            ? document.querySelector(OFFICE_FIELD_SELECTOR)
            : findParticipantDropdownByLabel(document, target);
        if (!dd) { console.warn('[Autofill] No dropdown found for', target); return; }
        const combo = window.$find && window.$find(dd.id);
        if (!combo) { console.warn('[Autofill] Telerik $find unavailable for', dd.id); return; }
        combo.requestItems('', false);
        let last = -1;
        for (let i = 0; i < 20; i++) {              // wait up to ~6s for the list to stop growing
            await new Promise(r => setTimeout(r, 300));
            const n = combo.get_items().get_count();
            if (n > 0 && n === last) break;
            last = n;
        }
        const items = [];
        for (let i = 0; i < combo.get_items().get_count(); i++) {
            const it = combo.get_items().getItem(i);
            items.push({ value: it.get_value(), text: it.get_text() });
        }
        console.table(items);

        const known = {
            Estimator:   Object.keys(estimatorDatabase),
            Coordinator: Object.values(estimatorDatabase).map(e => e.jfc && e.jfc.value)
                            .concat(Object.keys(coordinatorOverrideDatabase), Object.keys(jfcToMitJfcTl)),
            Supervisor:  Object.values(estimatorDatabase).map(e => e.supervisor && e.supervisor.value),
        }[target];
        if (known) {
            const have = new Set(items.map(i => String(i.value)));
            const missing = Array.from(new Set(known.filter(Boolean))).filter(v => !have.has(String(v)));
            console.log(missing.length
                ? `[Autofill] ${target} IDs in the script but NOT in the loaded list (list may be truncated):`
                : `[Autofill] All ${target} IDs in the script were found in the loaded list.`, missing);
        }
        return items;
    }

    window.ServproAutofill = { version: VERSION, dump, list };

    // ---------- INIT ----------
    function initialize() {
        console.log(`SERVPRO Auto-Fill v${VERSION} initialized`);
        if (isJobPage()) startWatcher('modal');
        if (isCreatePage()) startWatcher('page');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize);
    } else {
        initialize();
    }
})();
