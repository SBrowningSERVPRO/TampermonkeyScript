// ==UserScript==
// @name         SERVPRO Office Auto-Fill
// @namespace    http://tampermonkey.net/
// @version      10.28
// @description  Auto-fill participant dropdowns based on selected SERVPRO office and estimator
// @author       Samuel Browning (with fixes)
// @match        https://servpro.ngsapps.net/*
// @updateURL    https://github.com/SBrowningSERVPRO/TampermonkeyScript/raw/main/script.user.js
// @downloadURL  https://github.com/SBrowningSERVPRO/TampermonkeyScript/raw/main/script.user.js
// @supportURL   https://github.com/SBrowningSERVPRO/TampermonkeyScript
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    // Track which fields have been manually changed by the user
    const userModifiedFields = new Set();

    // Track if we're in edit mode
    let isEditMode = false;

    // Track the edit mode mutation observer so it can be disconnected
    let editModeObserver = null;

    // Track already-processed iframes to avoid duplicate setup
    const processedIframes = new WeakSet();

    // ==================== JFC → MIT JFC TL MAPPING ====================
    const jfcToMitJfcTl = {
        '154121': { value: '216571', text: 'Fisher, Ebony' },     // Luce, Ashlee
        '192726': { value: '216571', text: 'Fisher, Ebony' },     // Oden-McIntyre, Lolita
        '205791': { value: '216571', text: 'Fisher, Ebony' },     // Greene, Dawn
        '178596': { value: '216571', text: 'Fisher, Ebony' },     // Hanchey, Katelyn
        '192734': { value: '216571', text: 'Fisher, Ebony' },     // Carden, Valerie
        '214744': { value: '216571', text: 'Fisher, Ebony' },     // Winfree, Tyonna
        '211953': { value: '216571', text: 'Fisher, Ebony' },     // Harrell, Madelyn
        '193188': { value: '216571', text: 'Fisher, Ebony' },     // Ange, Diane
        '7406':   { value: '216571', text: 'Fisher, Ebony' },     // Stroud, Kathryn (fixed from 7046)
        '77219':  { value: '216571', text: 'Fisher, Ebony' },     // Hubbell, Stacey
        '172368': { value: '216571', text: 'Fisher, Ebony' },
        '218021': { value: '216571', text: 'Fisher, Ebony' },
        '217289': { value: '216571', text: 'Fisher, Ebony' },     // Weaver, Haley

        '6794':   { value: '66515', text: 'Burgess, Cristine' },  // Parker, Sarah
        '191444': { value: '66515', text: 'Burgess, Cristine' },  // Echeverria, Cristal
        '211651': { value: '66515', text: 'Burgess, Cristine' },  // Browning, Samuel
        '173722': { value: '66515', text: 'Burgess, Cristine' },  // Jackson, Courtney
        '143694': { value: '66515', text: 'Burgess, Cristine' },  // Mason, Monica
        '173730': { value: '66515', text: 'Burgess, Cristine' },  // Moore, Tracy
        '177870': { value: '66515', text: 'Burgess, Cristine' },  // Riaz, Saud
        '168201': { value: '66515', text: 'Burgess, Cristine' }
    };
    // ====================================================================

    const NOT_APPLICABLE = { value: '3347', text: 'Not, Applicable' };
    const MIT_JFC_TL_BURGESS = { value: '66515', text: 'Burgess, Cristine' };
    const DIRECT_SALES = { value: '10803', text: 'Direct, Sales' };

    // ==================== COORDINATOR OVERRIDE MAPPING ====================
    // Some Coordinators are selected directly (no Estimator chosen at all).
    // For these, Estimator is always "Not Applicable".
    //
    // Optional per-entry fields:
    //   supervisor            - Supervisor to set (default: Not Applicable)
    //   mitJfcTl              - Mit JFC TL to set (default: Burgess, Cristine)
    //   office                - home office whose defaults fill the remaining
    //                           internal fields; null = leave those fields alone
    //   onlyWithoutEstimator  - only trigger when Estimator is blank or Not
    //                           Applicable. Needed for coordinators who are ALSO
    //                           an estimator's normal JFC, so picking that
    //                           estimator doesn't get wiped by the override.
    const coordinatorOverrideDatabase = {
        '154577': { name: 'Harrison, Anna', office: 'SERVPRO of Chesterfield' },
        '217422': { name: 'Green, Dominique', office: 'SERVPRO of Arlington' },
        '219645': { name: 'Bland, Kennedy', office: 'SERVPRO of Chesapeake' },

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

    // Decide whether a coordinator override should fire given the current Estimator value
    function shouldApplyCoordinatorOverride(coordinatorValue, estimatorValue) {
        const data = coordinatorOverrideDatabase[coordinatorValue];
        if (!data) return false;
        if (data.onlyWithoutEstimator) {
            return !estimatorValue || estimatorValue === NOT_APPLICABLE.value;
        }
        return true;
    }

    // ==================== SUPERVISOR OVERRIDE TRIGGERS ====================
    // Picking one of these Supervisors (with no Estimator) runs the linked
    // coordinator override, which also fills in the Coordinator itself.
    // Estimators whose own supervisor is Direct Sales (e.g. Morgan, Bobby)
    // are unaffected because the trigger only fires with no Estimator.
    const supervisorOverrideTriggers = {
        [DIRECT_SALES.value]: '192726', // Direct, Sales -> Oden-McIntyre, Lolita
    };

    function getSupervisorTriggeredCoordinator(supervisorValue, estimatorValue) {
        const coord = supervisorOverrideTriggers[supervisorValue];
        if (!coord) return null;
        if (estimatorValue && estimatorValue !== NOT_APPLICABLE.value) return null;
        return coord;
    }

    // While an override is writing fields, ignore the change events it causes
    // (prevents the Coordinator/Supervisor monitors from re-triggering in a loop)
    let overrideBusyUntil = 0;
    // ====================================================================

    // Large Loss supervisor
    const TEAM_EXTREME = { value: '25561', text: 'Team, Extreme' };

    // Shared recon back-office values
    const BO_NA = { value: '3347', text: 'Not, Applicable' };
    const BO_RECON_ARL = { value: '179364', text: 'Team, Recon Arlington - Back Office' };

    // Estimator database with supervisor and JFC mappings
    // Verified against Teams List dated 10.30.2026
    const estimatorDatabase = {
        // ===== CHESTERFIELD =====
        // Team One (Phil Griffith)
        '2071':   { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '154121', text: 'Luce, Ashlee' }, office: 'SERVPRO of Chesterfield' },        // Crenshaw, Justin
        '80083':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '154121', text: 'Luce, Ashlee' }, office: 'SERVPRO of Chesterfield' },        // McClellan, Hampton
        '11138':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '191444', text: 'Echeverria, Cristal' }, office: 'SERVPRO of Chesterfield' }, // Slaasted, Evan
        '2058':   { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '205791', text: 'Greene, Dawn' }, office: 'SERVPRO of Chesterfield' },        // Ballas, Justin
        '28458':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '205791', text: 'Greene, Dawn' }, office: 'SERVPRO of Chesterfield' },        // Snyder, Matthew
        '80068':  { supervisor: { value: '21779', text: 'Team, One' }, jfc: { value: '178596', text: 'Hanchey, Katelyn' }, office: 'SERVPRO of Chesterfield' },    // Bahen, Nathan

        // Team Three (Matthew Harding)
        '24446':  { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '178596', text: 'Hanchey, Katelyn' }, office: 'SERVPRO of Chesterfield' },  // Fuentes-Bonilla, Nancy
        '20779':  { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '192734', text: 'Carden, Valerie' }, office: 'SERVPRO of Chesterfield' },   // Fleming, Chris
        '115061': { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '6794', text: 'Parker, Sarah' }, office: 'SERVPRO of Chesterfield' },       // Padilla, Paola
        '115064': { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '211953', text: 'Harrell, Madelyn' }, office: 'SERVPRO of Chesterfield' },  // Leon Carrasco, Andres
        '145240': { supervisor: { value: '21781', text: 'Team, Three' }, jfc: { value: '211953', text: 'Harrell, Madelyn' }, office: 'SERVPRO of Chesterfield' },  // Abdullah, Ghazi

        // Contents
        '195592': { supervisor: { value: '192286', text: 'Team, Contents - Chesterfield' }, jfc: { value: '211651', text: 'Browning, Samuel' }, office: 'SERVPRO of Chesterfield' }, // Romano, John
        '17879':  { supervisor: { value: '192286', text: 'Team, Contents - Chesterfield' }, jfc: { value: '211651', text: 'Browning, Samuel' }, office: 'SERVPRO of Chesterfield' }, // Genest, Brian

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
        '211271': { supervisor: { value: '151611', text: 'Chesapeake, Team One' }, jfc: { value: '173730', text: 'Moore, Tracy' }, office: 'SERVPRO of Chesapeake' },     // Meehan, Charles
        '214356': { supervisor: { value: '151611', text: 'Chesapeake, Team One' }, jfc: { value: '219295', text: 'Browning, Jack' }, office: 'SERVPRO of Chesapeake' },   // Lopez, Christopher

        // Team Two (Kevin Bernard)
        '2061':   { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '173722', text: 'Jackson, Courtney' }, office: 'SERVPRO of Chesapeake' }, // Bernard, Kevin
        '3762':   { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '192734', text: 'Carden, Valerie' }, office: 'SERVPRO of Chesapeake' },   // Proffitt, Matthew
        '173718': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '173730', text: 'Moore, Tracy' }, office: 'SERVPRO of Chesapeake' },      // Luther, Susanne
        '211361': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '143694', text: 'Mason, Monica' }, office: 'SERVPRO of Chesapeake' },     // Price, Brittany
                '173740': { supervisor: { value: '173947', text: 'Chesapeake, Team Two' }, jfc: { value: '219295', text: 'Browning, Jack' }, office: 'SERVPRO of Chesapeake' },   // Davis, Sean  // Team TBD per list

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
        '177893': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '214744', text: 'Winfree, Tyonna' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },               // Fernandez, Alexis
        '177894': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '214744', text: 'Winfree, Tyonna' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },               // Khalaf, Qusay
        '193238': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '192726', text: 'Oden-McIntyre, Lolita' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },                  // Lucas, Teddy
        '217215': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '214744', text: 'Winfree, Tyonna' }, office: 'SERVPRO of Arlington', backOffice: { value: '179363', text: 'Team, Water' } },               // Rodriguez, Carlos
        // Team Contents
        '214587': { supervisor: { value: '177988', text: 'Arlington, Team' }, jfc: { value: '177870', text: 'Riaz, Saud' }, office: 'SERVPRO of Arlington', backOffice: { value: '179362', text: 'Team, Contents - Arlington' } },     // Hill, Anizja

        // Team Rec Arlington (Jeremy McCallister)
        '190914': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },     // Albrich, Al
        '204894': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },     // Guy, Daniel
        '220119': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '193188', text: 'Ange, Diane' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL },     // Vinson, Royce
        '177898': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL }, // Sines, Jason
        '216489': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL }, // Dunlap, Stephen
        '220118': { supervisor: { value: '218606', text: 'Team, Rec Arlington' }, jfc: { value: '7406', text: 'Stroud, Kathryn' }, office: 'SERVPRO of Arlington', backOffice: BO_RECON_ARL }, // Orlowski, Shane
    };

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

    const defaultExternalParticipants = {
        //'ctl00_ContentPlaceHolder1_JobParentInformation_ExternalParticipants_SystemCompanyParticipantCombobox_2':    { value: '2169730', text: 'Not Applicable' },
        //'ctl00_ContentPlaceHolder1_JobParentInformation_ExternalParticipants_SystemIndividualParticipantCombobox_4': { value: '8189271', text: 'Applicable, Not' },
        'ctl00_ContentPlaceHolder1_JobParentInformation_ExternalParticipants_SystemCompanyParticipantCombobox_5':    { value: '685334', text: 'Not Applicable' },
        'ctl00_ContentPlaceHolder1_JobParentInformation_ExternalParticipants_SystemIndividualParticipantCombobox_9': { value: '8303624', text: 'Applicable, Not' },
        'ctl00_ContentPlaceHolder1_JobParentInformation_ExternalParticipants_SystemCompanyParticipantCombobox_24':   { value: '997313', text: 'not applicable' },
        'ctl00_ContentPlaceHolder1_JobParentInformation_ExternalParticipants_SystemIndividualParticipantCombobox_33':{ value: '3450405', text: 'Applicable, Not' },
    };

    // ==================== HELPER FUNCTIONS ====================

    function getParticipantLabel(comboBoxElement) {
        const parentTable = comboBoxElement.closest('table[style="width: 100%;"]');
        if (!parentTable) return null;
        const labelSpan = parentTable.querySelector('.DashLabelFontStyle');
        return labelSpan ? labelSpan.textContent.trim() : null;
    }

    function isCompensationPlanDropdown(comboBoxElement) {
        const id = comboBoxElement.id || '';
        return id.includes('CompensationPlanComboBox');
    }

    function getCurrentDropdownValue(comboBoxElement) {
        const input = comboBoxElement.querySelector('input.rcbInput');
        const hiddenField = comboBoxElement.querySelector('input[type="hidden"][name*="_ClientState"]');
        if (!input || !hiddenField) return null;
        try {
            const clientState = JSON.parse(hiddenField.value);
            return { value: clientState.value, text: clientState.text || input.value };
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

    // Find a single participant dropdown by its label within a given context (document or iframe doc)
    function findParticipantDropdownByLabel(context, label) {
        const dropdowns = context.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox, div[id*="Estimator"].RadComboBox');
        let found = null;
        dropdowns.forEach(dropdown => {
            if (isCompensationPlanDropdown(dropdown)) return;
            if (getParticipantLabel(dropdown) === label) found = dropdown;
        });
        return found;
    }

    function setDropdownValue(comboBoxElement, value, text, forceUpdate = false, retryCount = 0) {
        const maxRetries = 3;
        const retryDelay = 300;

        const input = comboBoxElement.querySelector('input.rcbInput');
        const hiddenField = comboBoxElement.querySelector('input[type="hidden"][name*="_ClientState"]');

        if (!input || !hiddenField) {
            if (retryCount < maxRetries) {
                setTimeout(() => setDropdownValue(comboBoxElement, value, text, forceUpdate, retryCount + 1), retryDelay);
                return false;
            }
            return false;
        }

        if (!isDropdownReady(comboBoxElement) && retryCount < maxRetries) {
            setTimeout(() => setDropdownValue(comboBoxElement, value, text, forceUpdate, retryCount + 1), retryDelay);
            return false;
        }

        const fieldId = input.id || input.name;
        if (!forceUpdate && userModifiedFields.has(fieldId)) {
            return true;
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
        console.log(`✓ Set ${fieldId} → ${text}`);
        return true;
    }

    function waitForDropdownsReady(context, callback, timeout = 5000) {
        const startTime = Date.now();
        function checkReady() {
            const dropdowns = context.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox, div[id*="Estimator"].RadComboBox');
            if (dropdowns.length === 0) {
                if (Date.now() - startTime < timeout) { setTimeout(checkReady, 200); return; }
                callback(); return;
            }
            let readyCount = 0;
            dropdowns.forEach(d => { if (!isCompensationPlanDropdown(d) && isDropdownReady(d)) readyCount++; });
            if (readyCount > 0 || Date.now() - startTime >= timeout) { callback(); }
            else { setTimeout(checkReady, 200); }
        }
        checkReady();
    }

    // ==================== APPLY ESTIMATOR CONFIG ====================

    function applyEstimatorConfig(estimatorValue, context = document) {
        const estimatorData = estimatorDatabase[estimatorValue];
        if (!estimatorData) { console.warn('Estimator ID not in estimatorDatabase:', estimatorValue); return; }

        waitForDropdownsReady(context, () => {
            const participantDropdowns = context.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox, div[id*="Estimator"].RadComboBox');
            const officeConfig = officeConfigs[estimatorData.office];

            // Stage 1: Supervisor
            participantDropdowns.forEach(dropdown => {
                if (isCompensationPlanDropdown(dropdown)) return;
                const label = getParticipantLabel(dropdown);
                if (label === 'Supervisor' && estimatorData.supervisor) {
                    setDropdownValue(dropdown, estimatorData.supervisor.value, estimatorData.supervisor.text, true);
                }
            });

            // Stage 2: Coordinator
            setTimeout(() => {
                participantDropdowns.forEach(dropdown => {
                    if (isCompensationPlanDropdown(dropdown)) return;
                    const label = getParticipantLabel(dropdown);
                    if (label === 'Coordinator' && estimatorData.jfc) {
                        setDropdownValue(dropdown, estimatorData.jfc.value, estimatorData.jfc.text, true);
                    }
                });
            }, 150);

            // Stage 3: Back Office Team
            setTimeout(() => {
                participantDropdowns.forEach(dropdown => {
                    if (isCompensationPlanDropdown(dropdown)) return;
                    const label = getParticipantLabel(dropdown);
                    if (label === 'Back Office Team') {
                        const bo = estimatorData.backOffice
                            || (officeConfig && officeConfig['Back Office Team'])
                            || { value: '3347', text: 'Not, Applicable' };
                        setDropdownValue(dropdown, bo.value, bo.text, true);
                    }
                });
            }, 300);

            // Stage 4: Mit JFC TL
            setTimeout(() => {
                participantDropdowns.forEach(dropdown => {
                    if (isCompensationPlanDropdown(dropdown)) return;
                    const label = getParticipantLabel(dropdown);
                    if (label === 'Mit JFC TL') {
                        const mitConfig = estimatorData.jfc && jfcToMitJfcTl[estimatorData.jfc.value];
                        if (mitConfig) {
                            setDropdownValue(dropdown, mitConfig.value, mitConfig.text, true);
                        } else if (officeConfig && officeConfig['Mit JFC TL']) {
                            const s = officeConfig['Mit JFC TL'];
                            setDropdownValue(dropdown, s.value, s.text, true);
                        }
                    }
                });
            }, 450);

            // Stage 5: Remaining office-wide fields.
            // Always run this (not just in edit mode) — on the Create Job page these
            // fields are normally seeded once by the Office dropdown, but if a
            // Coordinator override previously filled them with a *different*
            // office's defaults, changing the Estimator afterward needs to
            // re-sync everything to the newly selected estimator's office.
            if (officeConfig) {
                setTimeout(() => {
                    participantDropdowns.forEach(dropdown => {
                        if (isCompensationPlanDropdown(dropdown)) return;
                        const label = getParticipantLabel(dropdown);
                        if (!label || ['Estimator', 'Supervisor', 'Coordinator', 'Back Office Team', 'Mit JFC TL'].includes(label)) return;
                        if (!officeConfig[label]) return;

                        if (label === 'Marketing') {
                            const cur = getCurrentDropdownValue(dropdown);
                            if (cur && cur.value && cur.value !== '' && cur.value !== '3347' && cur.text !== 'Select') {
                                console.log(`Preserving Marketing value: ${cur.text}`);
                                return;
                            }
                        }
                        const s = officeConfig[label];
                        setDropdownValue(dropdown, s.value, s.text, true);
                    });

                    if (!isEditMode) {
                        setTimeout(() => setExternalParticipantDefaults(), 200);
                    }
                }, 600);
            }
        });
    }

    // ==================== APPLY COORDINATOR OVERRIDE ====================
    // Triggered when Coordinator is one of the special-case people in
    // coordinatorOverrideDatabase. Estimator is forced to Not Applicable,
    // Supervisor and Mit JFC TL come from the entry (or the N/A / Burgess
    // defaults), and if the entry has an office, every other internal
    // participant field gets that office's defaults.

    function applyCoordinatorOverride(coordinatorValue, context = document) {
        const overrideData = coordinatorOverrideDatabase[coordinatorValue];
        if (!overrideData) return;

        const supervisor = overrideData.supervisor || NOT_APPLICABLE;
        const mitJfcTl = overrideData.mitJfcTl || MIT_JFC_TL_BURGESS;

        overrideBusyUntil = Date.now() + 1500;

        waitForDropdownsReady(context, () => {
            overrideBusyUntil = Date.now() + 1500; // staged writes finish ~650ms later

            // Stage 1: Estimator -> Not Applicable, Coordinator -> this person
            // (Coordinator is set here so a Supervisor-triggered override fills it in)
            const estimatorDropdown = findParticipantDropdownByLabel(context, 'Estimator');
            if (estimatorDropdown) {
                setDropdownValue(estimatorDropdown, NOT_APPLICABLE.value, NOT_APPLICABLE.text, true);
            }
            const coordinatorDropdown = findParticipantDropdownByLabel(context, 'Coordinator');
            if (coordinatorDropdown) {
                const cur = getCurrentDropdownValue(coordinatorDropdown);
                if (!cur || cur.value !== coordinatorValue) {
                    setDropdownValue(coordinatorDropdown, coordinatorValue, overrideData.name, true);
                }
            }

            // Stage 2: Supervisor
            setTimeout(() => {
                const supervisorDropdown = findParticipantDropdownByLabel(context, 'Supervisor');
                if (supervisorDropdown) {
                    setDropdownValue(supervisorDropdown, supervisor.value, supervisor.text, true);
                }
            }, 150);

            // Stage 3: Mit JFC TL
            setTimeout(() => {
                const mitDropdown = findParticipantDropdownByLabel(context, 'Mit JFC TL');
                if (mitDropdown) {
                    setDropdownValue(mitDropdown, mitJfcTl.value, mitJfcTl.text, true);
                }
            }, 300);

            // Stage 4: Remaining internal participant fields -> home-office defaults
            const officeConfig = overrideData.office ? officeConfigs[overrideData.office] : null;
            setTimeout(() => {
                if (officeConfig) {
                    const participantDropdowns = context.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox, div[id*="Estimator"].RadComboBox');
                    participantDropdowns.forEach(dropdown => {
                        if (isCompensationPlanDropdown(dropdown)) return;
                        const label = getParticipantLabel(dropdown);
                        if (!label || ['Estimator', 'Supervisor', 'Coordinator', 'Mit JFC TL'].includes(label)) return;
                        if (!officeConfig[label]) return;

                        if (label === 'Marketing') {
                            const cur = getCurrentDropdownValue(dropdown);
                            if (cur && cur.value && cur.value !== '' && cur.value !== '3347' && cur.text !== 'Select') {
                                console.log(`Preserving Marketing value: ${cur.text}`);
                                return;
                            }
                        }
                        const s = officeConfig[label];
                        setDropdownValue(dropdown, s.value, s.text, true);
                    });
                }

                // On the create-job page also reset external participant defaults
                if (context === document) {
                    setTimeout(() => setExternalParticipantDefaults(), 200);
                }
            }, 450);
        });
    }

    // ==================== EDIT MODAL + JOB PAGE WATCHER (polling) ====================

    function isJobPage() {
        return /\/Enterprise\/Module\/Job\//i.test(window.location.pathname);
    }

    // Returns the selected value ('' if empty), or null if the dropdown isn't in the DOM yet
    function getComboValue(doc, label) {
        const dd = findParticipantDropdownByLabel(doc, label);
        if (!dd) return null;
        const hf = dd.querySelector('input[type="hidden"][name*="_ClientState"]');
        if (!hf) return null;
        try { return JSON.parse(hf.value).value || ''; }
        catch (e) { return ''; }
    }

    function startJobPageModalWatcher() {
        if (!isJobPage()) return;
        console.log('Job page detected — starting polling modal watcher');

        const s = {
            doc: null,          // iframe document of the current modal session
            readyAt: 0,         // when the Estimator dropdown first became ready
            initialized: false, // baseline taken / initial config applied
            lastEst: null,
            lastCoord: null,
            lastSup: null,
            busyUntil: 0,       // ignore changes caused by our own writes
            resync: false
        };

        function endSession() {
            if (s.doc) console.log('Edit modal closed');
            s.doc = null; s.readyAt = 0; s.initialized = false;
            s.lastEst = null; s.lastCoord = null; s.lastSup = null; s.busyUntil = 0; s.resync = false;
            isEditMode = false;
            userModifiedFields.clear();
        }

        function runConfig(est, coord) {
            // Special-case Coordinator takes priority (when its conditions are met)
            if (coord && shouldApplyCoordinatorOverride(coord, est)) {
                console.log('Applying coordinator override for', coord);
                applyCoordinatorOverride(coord, s.doc);
            } else if (est) {
                console.log('Applying estimator config for', est);
                applyEstimatorConfig(est, s.doc);
            } else {
                return false;
            }
            s.busyUntil = Date.now() + 1500; // staged writes take ~600-800ms
            s.resync = true;
            return true;
        }

        function tick() {
            try {
                const modal = document.querySelector('#RadWindowWrapper_ctl00_ContentPlaceHolder1_RadWindow_Common');
                const visible = modal && modal.offsetParent !== null && modal.style.display !== 'none';
                if (!visible) { if (s.doc) endSession(); return; }

                const iframe = modal.querySelector('iframe[name="RadWindow_Common"]');
                if (!iframe) return;

                let doc = null;
                try { doc = iframe.contentDocument || iframe.contentWindow.document; }
                catch (e) { return; }
                if (!doc || doc.readyState !== 'complete' || !doc.body) return;

                // A new document object = a new modal session, even if the iframe element is reused
                if (doc !== s.doc) {
                    endSession();
                    s.doc = doc;
                    isEditMode = true;
                    console.log('Edit modal document detected — new session');
                }

                if (Date.now() < s.busyUntil) return;

                const est = getComboValue(doc, 'Estimator');
                if (est === null) return; // not rendered yet; just try again next tick
                const estDropdown = findParticipantDropdownByLabel(doc, 'Estimator');
                if (!estDropdown || !isDropdownReady(estDropdown)) return;

                const coordRaw = getComboValue(doc, 'Coordinator');
                const coord = coordRaw === null ? '' : coordRaw;

                const supRaw = getComboValue(doc, 'Supervisor');
                const sup = supRaw === null ? '' : supRaw;

                // Let the modal settle briefly before the first apply
                if (!s.readyAt) { s.readyAt = Date.now(); return; }
                if (Date.now() - s.readyAt < 600) return;

                // After our own writes finish, take a new baseline without re-triggering
                if (s.resync) {
                    s.lastEst = est; s.lastCoord = coord; s.lastSup = sup; s.resync = false;
                    return;
                }

                if (!s.initialized) {
                    s.initialized = true;
                    s.lastEst = est; s.lastCoord = coord; s.lastSup = sup;
                    runConfig(est, coord);
                    return;
                }

                // Coordinator changed to a special-case person
                if (coord !== s.lastCoord && coord && shouldApplyCoordinatorOverride(coord, est)) {
                    s.lastCoord = coord; s.lastEst = est; s.lastSup = sup;
                    runConfig(est, coord);
                    return;
                }

                // Supervisor changed to a trigger (e.g. Direct Sales) with no Estimator
                if (sup !== s.lastSup) {
                    const triggered = getSupervisorTriggeredCoordinator(sup, est);
                    if (triggered) {
                        s.lastSup = sup; s.lastCoord = coord; s.lastEst = est;
                        console.log('Supervisor', sup, 'triggered coordinator override for', triggered);
                        runConfig(est, triggered);
                        return;
                    }
                }

                // Estimator changed
                if (est !== s.lastEst && est) {
                    s.lastEst = est; s.lastCoord = coord; s.lastSup = sup;
                    if (!estimatorDatabase[est]) {
                        console.warn('Estimator ID not in estimatorDatabase:', est);
                        return;
                    }
                    runConfig(est, ''); // estimator change should use estimator logic
                    return;
                }

                s.lastEst = est; s.lastCoord = coord; s.lastSup = sup;
            } catch (e) {
                console.error('Modal watcher error:', e);
            }
        }

        setInterval(tick, 500);
    }

    // ==================== CREATE JOB PAGE ====================

    function setupEstimatorMonitor() {
        waitForDropdownsReady(document, () => {
            const participantDropdowns = document.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox');
            let estimatorDropdown = null;

            participantDropdowns.forEach(dropdown => {
                if (isCompensationPlanDropdown(dropdown)) return;
                const label = getParticipantLabel(dropdown);
                if (label === 'Estimator') estimatorDropdown = dropdown;
            });

            if (!estimatorDropdown) return;

            const estimatorInput = estimatorDropdown.querySelector('input.rcbInput');
            const estimatorHiddenField = estimatorDropdown.querySelector('input[type="hidden"][name*="_ClientState"]');
            if (!estimatorInput || !estimatorHiddenField) return;

            const observer = new MutationObserver(mutations => {
                mutations.forEach(m => {
                    if (m.type === 'attributes' && m.attributeName === 'value') {
                        try {
                            const cs = JSON.parse(estimatorHiddenField.value);
                            if (cs && cs.value) setTimeout(() => applyEstimatorConfig(cs.value), 200);
                        } catch (e) {}
                    }
                });
            });
            observer.observe(estimatorHiddenField, { attributes: true, attributeFilter: ['value'] });

            estimatorInput.addEventListener('change', () => {
                setTimeout(() => {
                    try {
                        const cs = JSON.parse(estimatorHiddenField.value);
                        if (cs && cs.value) applyEstimatorConfig(cs.value);
                    } catch (e) {}
                }, 200);
            });
        });
    }

    function setupCoordinatorMonitor() {
        waitForDropdownsReady(document, () => {
            const coordinatorDropdown = findParticipantDropdownByLabel(document, 'Coordinator');
            if (!coordinatorDropdown) return;

            const coordinatorInput = coordinatorDropdown.querySelector('input.rcbInput');
            const coordinatorHiddenField = coordinatorDropdown.querySelector('input[type="hidden"][name*="_ClientState"]');
            if (!coordinatorInput || !coordinatorHiddenField) return;

            // Check the current Coordinator + Estimator and fire the override if it applies
            function checkCoordinator() {
                if (Date.now() < overrideBusyUntil) return;
                try {
                    const cs = JSON.parse(coordinatorHiddenField.value);
                    const est = getComboValue(document, 'Estimator') || '';
                    if (cs && cs.value && shouldApplyCoordinatorOverride(cs.value, est)) {
                        applyCoordinatorOverride(cs.value);
                    }
                } catch (e) {}
            }

            const observer = new MutationObserver(mutations => {
                mutations.forEach(m => {
                    if (m.type === 'attributes' && m.attributeName === 'value') {
                        setTimeout(checkCoordinator, 200);
                    }
                });
            });
            observer.observe(coordinatorHiddenField, { attributes: true, attributeFilter: ['value'] });

            coordinatorInput.addEventListener('change', () => {
                setTimeout(checkCoordinator, 200);
            });

            // Check the initial value in case Coordinator was already pre-set
            setTimeout(checkCoordinator, 200);
        });
    }

    function setupSupervisorMonitor() {
        waitForDropdownsReady(document, () => {
            const supervisorDropdown = findParticipantDropdownByLabel(document, 'Supervisor');
            if (!supervisorDropdown) return;

            const supervisorInput = supervisorDropdown.querySelector('input.rcbInput');
            const supervisorHiddenField = supervisorDropdown.querySelector('input[type="hidden"][name*="_ClientState"]');
            if (!supervisorInput || !supervisorHiddenField) return;

            function checkSupervisor() {
                if (Date.now() < overrideBusyUntil) return;
                try {
                    const cs = JSON.parse(supervisorHiddenField.value);
                    const est = getComboValue(document, 'Estimator') || '';
                    const triggered = cs && cs.value && getSupervisorTriggeredCoordinator(cs.value, est);
                    if (triggered) {
                        console.log('Supervisor', cs.value, 'triggered coordinator override for', triggered);
                        applyCoordinatorOverride(triggered);
                    }
                } catch (e) {}
            }

            const observer = new MutationObserver(mutations => {
                mutations.forEach(m => {
                    if (m.type === 'attributes' && m.attributeName === 'value') {
                        setTimeout(checkSupervisor, 200);
                    }
                });
            });
            observer.observe(supervisorHiddenField, { attributes: true, attributeFilter: ['value'] });

            supervisorInput.addEventListener('change', () => {
                setTimeout(checkSupervisor, 200);
            });
        });
    }

    function setExternalParticipantDefaults() {
        Object.keys(defaultExternalParticipants).forEach(elementId => {
            const element = document.getElementById(elementId);
            if (!element) return;
            const dropdown = element.closest('.RadComboBox');
            if (!dropdown) return;
            const setting = defaultExternalParticipants[elementId];
            setDropdownValue(dropdown, setting.value, setting.text);
        });
    }

    function setupUserChangeTracking() {
        const participantDropdowns = document.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox input.rcbInput');
        participantDropdowns.forEach(input => {
            const dropdown = input.closest('.RadComboBox');
            if (dropdown && isCompensationPlanDropdown(dropdown)) return;
            input.addEventListener('change', e => {
                userModifiedFields.add(e.target.id || e.target.name);
            });
            const arrow = input.closest('.RadComboBox').querySelector('.rcbArrowCell a');
            if (arrow) {
                arrow.addEventListener('click', () => {
                    setTimeout(() => userModifiedFields.add(input.id || input.name), 500);
                });
            }
        });
    }

    function applyOfficeConfig(officeName) {
        const config = officeConfigs[officeName];
        if (!config) return;

        waitForDropdownsReady(document, () => {
            const participantDropdowns = document.querySelectorAll('div[id*="EstimatorComboBox"].RadComboBox');
            participantDropdowns.forEach(dropdown => {
                if (isCompensationPlanDropdown(dropdown)) return;
                const label = getParticipantLabel(dropdown);
                if (!label || ['Estimator', 'Supervisor', 'Coordinator'].includes(label)) return;
                if (!config[label]) return;

                if (label === 'Marketing') {
                    const cur = getCurrentDropdownValue(dropdown);
                    if (cur && cur.value && cur.value !== '' && cur.value !== '3347' && cur.text !== 'Select') return;
                }
                const s = config[label];
                setDropdownValue(dropdown, s.value, s.text, true);
            });
            setTimeout(() => setExternalParticipantDefaults(), 200);
        });
    }

    function setupOfficeMonitor() {
        const officeDropdown = document.querySelector('#ctl00_ContentPlaceHolder1_JobParentInformation_GenaralInfo_comboBoxOffice_Input');
        const officeHiddenField = document.querySelector('#ctl00_ContentPlaceHolder1_JobParentInformation_GenaralInfo_comboBoxOffice_ClientState');
        if (!officeDropdown || !officeHiddenField) return;

        const observer = new MutationObserver(() => {
            const newOffice = officeDropdown.value;
            if (newOffice && officeConfigs[newOffice]) setTimeout(() => applyOfficeConfig(newOffice), 300);
        });
        observer.observe(officeDropdown, { attributes: true, attributeFilter: ['value'] });
        observer.observe(officeHiddenField, { attributes: true, attributeFilter: ['value'] });

        officeDropdown.addEventListener('change', () => {
            const officeName = officeDropdown.value;
            if (officeName && officeConfigs[officeName]) setTimeout(() => applyOfficeConfig(officeName), 300);
        });
    }

    function isCreateJobPage() {
        return window.location.pathname.includes('CreateJob.aspx');
    }

    // ==================== INIT ====================

    function initialize() {
        console.log('SERVPRO Auto-Fill v10.27 initialized');

        startJobPageModalWatcher();

        if (isCreateJobPage()) {
            setupOfficeMonitor();
            setTimeout(() => setupUserChangeTracking(), 1000);
            setTimeout(() => setupEstimatorMonitor(), 1500);
            setTimeout(() => setupCoordinatorMonitor(), 1500);
            setTimeout(() => setupSupervisorMonitor(), 1500);
            setTimeout(() => setExternalParticipantDefaults(), 800);

            const currentOffice = document.querySelector('#ctl00_ContentPlaceHolder1_JobParentInformation_GenaralInfo_comboBoxOffice_Input');
            if (currentOffice && currentOffice.value && officeConfigs[currentOffice.value]) {
                setTimeout(() => applyOfficeConfig(currentOffice.value), 1200);
            } else {
                setTimeout(() => applyOfficeConfig('SERVPRO of Chesterfield'), 1200);
            }
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize);
    } else {
        initialize();
    }

})();
