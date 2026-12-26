/* ============================================================
 * 全局状态与常量
 * 说明：显示层术语统一为「防护」，内部变量仍用 block。
 * ============================================================ */
let CARD_LIBRARY = {}, CHARACTER_LIBRARY = {}, ENEMY_LIBRARY = {}, LOG = {}, state = null, nextCardUid = 1;
let selectedCharKey = null, selectedEnemyKey = null, GLOSSARY_DATA = [];
const BASE_HAND_LIMIT = 8, BASE_DRAW_PER_TURN = 5, BASE_QUEUE_LIMIT = 4;
const INTENT_CAP = 5;
const isTouchOnly = window.matchMedia('(hover: none)').matches;

function bindEvent(id, event, fn) { const el = document.getElementById(id); if (el) el.addEventListener(event, fn); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }

function getDeepValue(obj, path) { return path.split('.').reduce((acc, part) => acc && acc[part], obj); }

function logT(key, params = {}) {
    let text = getDeepValue(LOG, key) || `<缺少文本: ${key}>`;
    for (const [k, v] of Object.entries(params)) text = text.replace(new RegExp(`\\$\\{${k}\\}`, 'g'), v);
    if (state && state.log) state.log.push(text);
    else console.log(text);
}

/* 风味台词钩子：按时机随机抽一句，同一时机默认每场只播一次 */
function say(moment, opts = {}) {
    if (!state || !state.character) return;
    const pool = state.character.quotes?.[moment];
    if (!pool || pool.length === 0) return;
    state.saidOnce = state.saidOnce || {};
    if (state.saidOnce[moment] && !opts.repeat) return;
    state.saidOnce[moment] = true;
    const line = pool[Math.floor(Math.random() * pool.length)];
    if (state.log) state.log.push(`<span class="quote">「${line}」</span>`);
}

function isSpecialCard(card) { return card?.tags?.includes('special') || card?.isChoice; }

/* ============================================================
 * 卡牌实例
 * ============================================================ */
function showCardTooltip(card, el) {
    const tip = document.getElementById('card-tooltip');
    let extra = '';
    if (card.states?.newborn) extra += '<br><span style="color:#9fc0e8;">[新生] 数值 -50%</span>';
    if (card.states?.mature) extra += '<br><span style="color:#e8c060;">[成熟] 数值 +100%</span>';
    if (card.states?.frostExtend) extra += '<br><span style="color:#7fb8d8;">[降温] 施加霜冻改为延长</span>';
    tip.innerHTML = `<div class="tip-name">${card.name}</div><div class="tip-desc">${card.description}${extra}</div>`;
    tip.classList.add('active');
    const rect = el.getBoundingClientRect(), tipRect = tip.getBoundingClientRect();
    let left = rect.left + rect.width / 2 - tipRect.width / 2, top = rect.top - tipRect.height - 8;
    if (left < 8) left = 8;
    if (left + tipRect.width > window.innerWidth - 8) left = window.innerWidth - tipRect.width - 8;
    if (top < 8) top = rect.bottom + 8;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
}
function hideCardTooltip() { document.getElementById('card-tooltip').classList.remove('active'); }

function makeCard(id) {
    const base = CARD_LIBRARY[id];
    const card = base ? Object.assign({}, base) : { id, name: '?', description: '', effects: [], tags: [] };
    card.effects = (card.effects || []).map(e => Object.assign({}, e));
    card.tags = [...(card.tags || [])];
    card.states = {}; card.uid = nextCardUid++;
    return card;
}

const CARD_GENERATORS = {
    chase: () => ({ id: 'chase', name: '追击', description: '三段伤害：2 × 攻击次数；4 × 调试次数；当前攻击力加成（仅此段吃攻击力）。', tags: ['special', 'attack'], states: {}, effects: [{ type: 'chaseThreeStage' }], uid: nextCardUid++ }),
    fill: () => ({ id: 'fill', name: '虚构', description: '造成 1 点伤害，获得 1 点防护。', tags: ['special', 'attack', 'buff'], states: {}, effects: [{ type: 'damage', value: 1 }, { type: 'block', value: 1 }], uid: nextCardUid++ }),
    chant_attack: () => ({ id: 'chant_attack', name: '吟诵攻击', description: '造成 6 点伤害。', tags: ['special', 'attack'], states: {}, effects: [{ type: 'damage', value: 6 }], uid: nextCardUid++ }),
    yingbian: () => ({ id: 'yingbian', name: '应变', description: '切换当前意图。', tags: ['special'], states: {}, effects: [{ type: 'switchIntent' }], uid: nextCardUid++ })
};
function generateCard(key) { return CARD_GENERATORS[key] ? CARD_GENERATORS[key]() : null; }

/* ============================================================
 * 玩家效果
 * ============================================================ */
function getAttackBonus() { return state?.player?.effects?.filter(e => e.type === 'attackBonus').reduce((s, e) => s + e.value, 0) || 0; }
function getDebugTimes() { return state?.player?.effects?.filter(e => e.type === 'debug_times').reduce((s, e) => s + e.value, 0) || 0; }
function getDebugPierce() { return state?.player?.effects?.filter(e => e.type === 'debug_pierce').reduce((s, e) => s + e.value, 0) || 0; }
function getDebugVuln() { return state?.player?.effects?.filter(e => e.type === 'debug_vuln').reduce((s, e) => s + e.value, 0) || 0; }

function addTimedEffect(type, value, turns) { state.player.effects.push({ type, value, turnsLeft: turns }); }

function tickPlayerEffects() {
    const before = state.player.effects.length;
    state.player.effects = state.player.effects.filter(e => { e.turnsLeft -= 1; return e.turnsLeft > 0; });
    if (before - state.player.effects.length > 0) logT('status.buffExpired');
}

/* ============================================================
 * 意图系统（B）
 * ============================================================ */
function initIntentSystem() {
    state.player.intent = 'attack';
    state.player.attackIntent = 0;
    state.player.defendIntent = 0;
}

function getIntentCount(side) {
    return side === 'attack' ? (state.player.attackIntent || 0) : (state.player.defendIntent || 0);
}

function setIntentCount(side, val) {
    if (side === 'attack') state.player.attackIntent = Math.max(0, Math.min(INTENT_CAP, val));
    else state.player.defendIntent = Math.max(0, Math.min(INTENT_CAP, val));
}

function switchIntent(keepHalf = false) {
    const cur = state.player.intent;
    const next = cur === 'attack' ? 'defend' : 'attack';
    let keep = 0;
    if (keepHalf) keep = Math.floor(getIntentCount(cur) / 2);
    // 普通切换：两边清零；吟诵切换：保留一半覆盖到新意图
    state.player.attackIntent = 0;
    state.player.defendIntent = 0;
    state.player.intent = next;
    if (keepHalf) setIntentCount(next, keep);
    logT('intent.switch', { to: next === 'attack' ? '攻击意图' : '防御意图', keep });
}

/* 判断一张牌属于哪类，用于意图增益/削弱 */
function getIntentCategory(card) {
    const hasAtk = card.tags?.includes('attack');
    const hasBuff = card.tags?.includes('buff');
    if (hasAtk && hasBuff) return 'mixed';
    if (hasAtk) return 'attack';
    if (hasBuff) return 'buff';
    return 'none';
}

/* 意图倍率：返回 { buffMul, nerfMul }，作用于首数值 */
function getIntentMultiplier(card) {
    if (state.character?.passive?.type !== 'intent') return { buffMul: 1, nerfMul: 1 };
    const cat = getIntentCategory(card);
    if (cat === 'mixed' || cat === 'none') return { buffMul: 1, nerfMul: 1 };
    const cur = state.player.intent;
    // 增益：当前意图对应牌种；削弱：对方意图对应牌种
    const isBuff = (cur === 'attack' && cat === 'attack') || (cur === 'defend' && cat === 'buff');
    const isNerf = (cur === 'attack' && cat === 'buff') || (cur === 'defend' && cat === 'attack');
    const cnt = getIntentCount(cur);
    if (isBuff) return { buffMul: 1 + (0.10 + 0.05 * Math.max(0, cnt - 1)) * (cnt > 0 ? 1 : 0), nerfMul: 1 };
    if (isNerf) return { buffMul: 1, nerfMul: 1 - Math.min(0.15, 0.05 + 0.025 * Math.max(0, cnt - 1)) };
    return { buffMul: 1, nerfMul: 1 };
}

function applyIntentToValue(card, base) {
    const { buffMul, nerfMul } = getIntentMultiplier(card);
    return Math.round(base * buffMul * nerfMul);
}

/* ============================================================
 * 霜冻 / 敌方 debuff
 * ============================================================ */
function getFrostTurns() { return state.enemy.debuffs.find(d => d.type === 'frost')?.turnsLeft || 0; }

function applyFrost(amount) {
    // 侵袭标签：结算期间施加窗口，改为延长
    if (state.resolvingCard?.states?.frostExtend && getFrostTurns() > 0) {
        extendFrost(amount);
        return;
    }
    const frost = state.enemy.debuffs.find(d => d.type === 'frost');
    if (!frost) { state.enemy.debuffs.push({ type: 'frost', turnsLeft: amount }); logT('frost.apply', { amount }); }
    else if (amount > frost.turnsLeft) { frost.turnsLeft = amount; logT('frost.refresh', { amount }); }
    else { logT('frost.already', { turnsLeft: frost.turnsLeft }); }
}
function extendFrost(amount) {
    const frost = state.enemy.debuffs.find(d => d.type === 'frost');
    if (!frost) return logT('frost.cannotExtend');
    frost.turnsLeft += amount; logT('frost.extend', { amount, turnsLeft: frost.turnsLeft });
}
function tickEnemyDebuffs() {
    for (const d of state.enemy.debuffs) d.turnsLeft -= 1;
    state.enemy.debuffs = state.enemy.debuffs.filter(d => d.turnsLeft > 0);
}
function getEnemyStatDown() {
    let atkDown = 0, blockDown = 0;
    for (const d of state.enemy.debuffs) if (d.type === 'stat_down') { atkDown += d.value; blockDown += d.value; }
    return { atkDown, blockDown };
}

/* ============================================================
 * 吟诵（全局）：挂在单位身上，倒计时 1 回合，同名最早为准
 * ============================================================ */
function addChant(sourceId, countdown, payload) {
    state.player.chants = state.player.chants || [];
    // 同名（按来源牌名）已存在则忽略
    if (state.player.chants.some(c => c.sourceId === sourceId)) return false;
    state.player.chants.push({ sourceId, countdown, payload });
    return true;
}
function tickChants() {
    const chants = state.player.chants || [];
    const firing = chants.filter(c => c.countdown <= 1);
    state.player.chants = chants.filter(c => c.countdown > 1).map(c => { c.countdown -= 1; return c; });
    for (const c of firing) {
        if (c.payload?.type === 'switchHalf') switchIntent(true);
        if (c.payload?.type === 'addIntent') {
            // 触发时读当前意图
            setIntentCount(state.player.intent, getIntentCount(state.player.intent) + (c.payload.value || 0));
            logT('chant.addIntent', { value: c.payload.value });
        }
    }
}

/* ============================================================
 * 被动：插入牌 / 追加追击
 * ============================================================ */
function runInsertCardPassive(trigger) {
    const passive = state.character?.passive;
    if (!passive) return false;
    // A：填充虚构
    if (passive.type === 'insertCard' && passive.trigger === trigger) {
        const isHand = passive.target === 'hand', container = isHand ? state.hand : state.queue, limit = isHand ? state.handLimit : state.queueLimit;
        let inserted = 0;
        if (passive.count === 'fillToLimit') {
            while (container.length < limit) { const card = generateCard(passive.card); if (!card) break; container.push(card); inserted++; }
        }
        if (inserted > 0) logT('passive.insertCard', { name: state.character.name, inserted });
        return inserted > 0;
    }
    // B：生成应变
    if (passive.type === 'intent' && trigger === 'turnStart') {
        if (!state.hand.some(c => c.id === 'yingbian')) {
            const card = generateCard('yingbian');
            if (card) { state.hand.push(card); logT('passive.insertCard', { name: state.character.name, inserted: 1 }); }
        }
        return true;
    }
    return false;
}

function runAppendSpecialAttack() {
    const passive = state.character?.passive;
    if (passive?.type !== 'appendSpecialAttack') return false;
    const card = generateCard('chase');
    if (card) { state.queue.push(card); logT('passive.appendChase', { name: state.character.name }); }
    return true;
}

function runDelayedCardEffects() {
    if (state.pendingChant) {
        const card = generateCard('chant_attack');
        if (card) { state.queue.push(card); logT('passive.chantAttack'); }
        state.pendingChant = false;
    }
}

/* ============================================================
 * 队列快照（修复 queuePosition 错位）
 * ============================================================ */
function snapshotQueuePositions() {
    state.queueSnapshot = state.queue.slice();
    state.queue.forEach((card, i) => { card.queuePosition = i + 1; });
}

/* 标签倍率：跟标签走，不跟角色走 */
function getCardStateMultiplier(card) {
    if (!card?.states) return 1;
    if (card.states.mature) return 2;
    if (card.states.newborn) return 0.5;
    return 1;
}
function makeDefaultSpecialAttackConfig() { return { perAttack: 2, perDebug: 4, flatBonus: 0 }; }

/* ============================================================
 * 敌人意图与被动
 * ============================================================ */
function rollEnemyIntentFromPool(pool) {
    const total = pool.reduce((s, e) => s + (e.weight || 1), 0); let r = Math.random() * total;
    for (const entry of pool) { r -= (entry.weight || 1); if (r <= 0) { const intent = { type: entry.type, value: entry.value }; if (entry.times) intent.times = entry.times; return intent; } }
    return { type: 'attack', value: 5 };
}
function fillEnemyQueue(limit) {
    state.enemy.queue = []; const pool = state.enemy.intentPool;
    for (let i = 0; i < limit; i++) {
        const intent = rollEnemyIntentFromPool(pool);
        if (intent.type === 'attack') runEnemyPassive('modifyAttackIntent', intent);
        state.enemy.queue.push(intent);
    }
}
function getDamageCapRemaining() { const v = runEnemyPassive('getRemainingDamageCap'); return v === undefined ? Infinity : v; }

function onPlayerDealtHpDamage(state, amount) {
    if (amount <= 0) return;
    const charPassive = state.character?.passive;
    // Snowy：造成直接伤害时施加霜冻（dot 伤害也算）
    if (charPassive?.type === 'applyFrostOnHpDamage') applyFrost(charPassive.value || 1);
}

/* ============================================================
 * 伤害结算（统一入口，修复 vuln / 意图）
 * ============================================================ */
function dealDirectDamage(state, amount, opts = {}) {
    if (amount <= 0) return 0;
    let dmg = amount;
    // 易伤：每级 +X%（vuln 现在真正参与计算）
    const vuln = state.enemy.debuffs.filter(d => d.type === 'vuln').reduce((s, d) => s + d.value, 0);
    if (vuln > 0) dmg = Math.round(dmg * (1 + 0.1 * vuln));
    const absorbed = Math.min(state.enemy.block, opts.pierce ? Math.max(0, dmg - opts.pierce) : dmg);
    state.enemy.block -= absorbed;
    const real = Math.min(dmg - absorbed, getDamageCapRemaining());
    state.enemy.hp = Math.max(0, state.enemy.hp - real);
    state.enemy.damageTakenThisTurn += real;
    state.currentCardRealDamage += real;
    return real;
}

/* ============================================================
 * 效果处理器
 * ============================================================ */
const EFFECT_HANDLERS = {
    damage(state, effect) {
        const mult = getCardStateMultiplier(state.resolvingCard);
        let base = Math.floor((effect.value || 0) * mult);
        base = applyIntentToValue(state.resolvingCard, base);
        base += getAttackBonus();
        const isCombo = state.resolvingCard?.tags?.includes('combo');
        const repeat = state.character?.passive?.type === 'extraDamageRepeat' && isCombo ? state.character.passive.value : 0;
        let times = (effect.times || 1) + repeat;
        let totalReal = 0;
        const pierce = getDebugPierce();
        for (let r = 0; r < times; r++) {
            if (state.enemy.hp <= 0) break;
            totalReal += dealDirectDamage(state, base, { pierce: r === 0 ? pierce : 0 });
        }
        logT('cards.damage', { baseDmg: base, times, totalReal });
        onPlayerDealtHpDamage(state, totalReal);
    },

    intentBlock(state, effect) {
        let v = effect.value;
        if (getIntentCount('defend') >= 3) v = effect.bonus;
        v = applyIntentToValue(state.resolvingCard, v);
        state.player.block = Math.min(state.player.maxHp, state.player.block + v);
        logT('cards.block', { v });
    },
    intentBoost(state, effect) {
        const cur = state.player.intent;
        setIntentCount(cur, getIntentCount(cur) + effect.value);
        logT('intent.boost', { value: effect.value });
    },
    intentControl(state, effect) {
        // 简化处理：随机禁行一种牌 1-2 回合
        const type = ['攻击', '增益', '减益'][Math.floor(Math.random() * 3)];
        let turns = getIntentCount('attack') >= 3 ? 2 : 1;
        state.enemy.debuffs.push({ type: `forbid_${type}`, turnsLeft: turns });
        logT('intent.control', { type, turns });
    },
    intentExchange(state, effect) {
        // 简化版交换：直接抽 2 弃 2，这里为了不打断流程，简单用同步逻辑实现
        // 正常应该弹窗，类似 conditionalExchange 的 else 分支
        logT('cards.exchange_normal', { count: effect.count || 2 });
        drawToLimit(effect.count || 2);
        // 简化的随机弃牌
        for(let i=0; i<(effect.count||2) && state.hand.length>0; i++){
            const idx = Math.floor(Math.random() * state.hand.length);
            const card = state.hand.splice(idx, 1)[0];
            card.states = {};
            state.playedPile.push(card);
            state.player.block = Math.min(state.player.maxHp, state.player.block + 2);
        }
        render();
    },

    damageWithPierce(state, effect) {
        const mult = getCardStateMultiplier(state.resolvingCard);
        let total = Math.floor((effect.value || 0) * mult);
        total = applyIntentToValue(state.resolvingCard, total) + getAttackBonus();
        const real = dealDirectDamage(state, total, { pierce: effect.pierce || 0 });
        logT('cards.damageByPierce', { total, p: effect.pierce || 0 });
        onPlayerDealtHpDamage(state, real);
    },

    lostHpDamage(state, effect) {
        const mult = getCardStateMultiplier(state.resolvingCard);
        let base = Math.floor((effect.flat || 0) * mult);
        base = applyIntentToValue(state.resolvingCard, base) + getAttackBonus();
        const bonus = Math.floor((state.enemy.maxHp - state.enemy.hp) * (effect.lostHpPercent || 0));
        const dmg = base + bonus;
        const real = dealDirectDamage(state, dmg);
        logT('special.lostHpDamage', { dmg, base, bonus });
        onPlayerDealtHpDamage(state, real);
    },

    damagePerFrost(state, effect) {
        const mult = getCardStateMultiplier(state.resolvingCard);
        let base = Math.floor((effect.base || 0) * mult);
        base = applyIntentToValue(state.resolvingCard, base) + getAttackBonus();
        const frost = getFrostTurns();
        const frostAdd = frost * (effect.perFrost || 0);
        const dmg = base + frostAdd;
        const real = dealDirectDamage(state, dmg);
        logT('special.damagePerFrost', { dmg, base, frostAdd });
        onPlayerDealtHpDamage(state, real);
    },

    damageComboPerFrost(state, effect) {
        const mult = getCardStateMultiplier(state.resolvingCard);
        let base = Math.floor((effect.baseValue || 0) * mult);
        base = applyIntentToValue(state.resolvingCard, base) + getAttackBonus();
        const times = (effect.baseTimes || 0) + getFrostTurns() * (effect.perFrost || 0);
        let totalReal = 0;
        for (let r = 0; r < times; r++) { if (state.enemy.hp <= 0) break; totalReal += dealDirectDamage(state, base); }
        logT('special.damageComboPerFrost', { base, times, totalReal });
        onPlayerDealtHpDamage(state, totalReal);
    },

    block(state, effect) {
        const mult = getCardStateMultiplier(state.resolvingCard);
        let v = Math.floor((effect.value || 0) * mult);
        v = applyIntentToValue(state.resolvingCard, v);
        state.player.block = Math.min(state.player.maxHp, state.player.block + v);
        logT('cards.block', { v });
    },

    applyStatDown(state, effect) {
        const val = effect.value + getFrostTurns() * (effect.perFrost || 0);
        const ext = state.enemy.debuffs.find(d => d.type === 'stat_down');
        if (ext && val > ext.value) { ext.value = val; ext.turnsLeft = effect.turns; }
        else if (!ext) state.enemy.debuffs.push({ type: 'stat_down', value: val, turnsLeft: effect.turns });
        logT('cards.applyStatDown', { val });
    },

    applyFrost(state, effect) { applyFrost(effect.value); },
    extendFrost(state, effect) { extendFrost(effect.value); },
    removeFrost(state, effect) { state.enemy.debuffs = state.enemy.debuffs.filter(d => d.type !== 'frost'); },

    tagQueueAttacks(state, effect) {
        for (const c of state.queue) if (c.tags.includes('attack')) c.states.frostExtend = true;
        logT('cards.tagQueue');
    },

    /* L 调试：攻击力改为 timed attackBonus */
    debugPower(state, effect) {
        addTimedEffect('attackBonus', effect.value || 1, effect.turns || 3);
        logT('debug.power', { value: effect.value || 1 });
    },
    debugTimes(state, effect) { addTimedEffect('debug_times', effect.value, effect.turns); logT('debug.times', { value: effect.value }); },
    debugPierce(state, effect) { addTimedEffect('debug_pierce', effect.value, effect.turns); logT('debug.pierce', { value: effect.value }); },
    debugVuln(state, effect) { addTimedEffect('debug_vuln', effect.value, effect.turns); logT('debug.vuln'); },
    debugWeak(state, effect) { addTimedEffect('debug_statdown', effect.value, effect.turns); logT('debug.weak', { val: effect.value, turns: effect.turns }); },
    debugBlockGain(state, effect) { addTimedEffect('debug_blockgain', 1, effect.turns); logT('debug.blockGain'); },

    debugCall(state, effect) {
        let count = 0;
        for (const c of state.queue) {
            if (!c.tags.includes('special') && c.tags.includes('attack')) { c.hasAdminTag = true; count++; }
        }
        logT('debug.call', { count });
    },

    /* L 追击：三段结构 */
    chaseThreeStage(state, effect) {
        const attacks = state.attacksThisTurn || 0;
        const debugs = state.debugCountThisTurn || 0;
        const timesBonus = getDebugTimes(); // debug_times 每层使第1、2段连击 +1
        const pierce = getDebugPierce();
        let totalReal = 0;
        // 第1段：2 × (攻击次数 + debug_times)
        let stage1Base = 2;
        let stage1Times = attacks + timesBonus;
        for (let i = 0; i < stage1Times; i++) totalReal += dealDirectDamage(state, stage1Base, { pierce: i === 0 ? pierce : 0 });
        // 第2段：4 × (调试次数 + debug_times)
        let stage2Base = 4;
        let stage2Times = debugs + timesBonus;
        for (let i = 0; i < stage2Times; i++) totalReal += dealDirectDamage(state, stage2Base);
        // 第3段：0 + 攻击力加成，固定单段，不吃 debug_times
        const stage3Base = getAttackBonus();
        if (stage3Base > 0) totalReal += dealDirectDamage(state, stage3Base);
        logT('special.specialDamage_hit', { base: stage1Base + stage2Base + stage3Base, times: stage1Times + stage2Times + (stage3Base > 0 ? 1 : 0), totalReal });
        onPlayerDealtHpDamage(state, totalReal);
        const statDownVal = state.player.effects.filter(e => e.type === 'debug_statdown').reduce((s, e) => s + e.value, 0);
        if (statDownVal > 0) {
            const ext = state.enemy.debuffs.find(d => d.type === 'stat_down');
            if (ext) { if (statDownVal > ext.value) { ext.value = statDownVal; ext.turnsLeft = 2; } }
            else state.enemy.debuffs.push({ type: 'stat_down', value: statDownVal, turnsLeft: 2 });
        }
        if (getDebugVuln() > 0) state.enemy.debuffs.push({ type: 'vuln', value: getDebugVuln(), turnsLeft: 2 });
    },

    /* B：切换意图 */
    switchIntent(state, effect) { switchIntent(false); },

    /* B：吟诵切换 */
    chantSwitch(state, effect) {
        const sourceId = state.resolvingCard?.id || 'chant_switch';
        addChant(sourceId, 1, { type: 'switchHalf' });
        logT('chant.queued', { name: state.resolvingCard?.name || '' });
    },

    /* B：吟诵加意图 */
    chantInvest(state, effect) {
        const cur = state.player.intent;
        setIntentCount(cur, getIntentCount(cur) - 1);
        const sourceId = state.resolvingCard?.id || 'chant_invest';
        addChant(sourceId, 1, { type: 'addIntent', value: 3 });
        logT('chant.queued', { name: state.resolvingCard?.name || '' });
    },

    /* A 的吟诵（旧机制保留）：清空队列 */
    chantClear(state, effect) {
        const remaining = state.queue.slice(1); let atk = 0, buff = 0;
        for (const c of remaining) {
            if (c.tags.includes('attack')) atk++;
            if (c.tags.includes('buff')) buff++;
        }
        state.queue = [state.queue[0]];
        if (atk > 0) addTimedEffect('attackBonus', atk * 2, 2);
        if (buff > 0) state.player.block += buff * 3;
        state.pendingChant = true;
        logT('special.chantClear', { atk, buff });
    },

    snowball(state, effect) {
        for (const c of state.queue) { c.effects.forEach(e => { if (e.value) e.value++; if (e.flat) e.flat++; }); }
        logT('cards.snowball');
    },

    insertCopyAtEnd(state, effect) {
        if (state.resolvingCard.queuePosition !== effect.requirePosition) return;
        const copy = makeCard(state.resolvingCard.id); copy.name += '·残响'; copy.tags.push('special');
        state.queue.push(copy); logT('cards.insertCopy');
    },

    activateTrait(state, effect) {
        const id = state.resolvingCard._activateTraitId; if (!id) return;
        const trait = state.enemy.traits.find(t => t.id === id);
        if (trait && !trait.active) { trait.active = true; logT('special.activateTrait', { name: trait.name }); }
    }
};

/* ============================================================
 * 敌人被动
 * ============================================================ */
const ENEMY_PASSIVE_HANDLERS = {
    fire_growth: { modifyAttackIntent(s, p, i) { i.value += s.enemy.attackGrowthStacks * (p.value || 0); }, onEnemyTurnEnd(s) { s.enemy.attackGrowthStacks += 1; } },
    counter_strike: { modifyAttackIntent(s, p, i) { i.value += Math.floor(s.enemy.lastPlayerDamageTaken * (p.ratio || 0)); }, onEnemyTurnEnd(s) { s.enemy.lastPlayerDamageTaken = s.enemy.damageTakenThisTurn; } },
    barrage: { modifyAttackIntent(s, p, i) { i.times = (i.times || 1) + 1; } },
    pierce_block: { getPierceAmount(s, p, a) { return Math.min(p.value, a); } },
    chill_player: { onPlayerTakeRealDamage(s, p, r) { if (r > 0) s.player.queueLimitPenalty = Math.max(s.player.queueLimitPenalty, p.value || 1); } },
    damage_cap: { getRemainingDamageCap(s, p) { return Math.max(0, Math.floor(s.enemy.maxHp * p.percent) - s.enemy.damageTakenThisTurn); } },
    regen: { onEnemyTurnStart(s, p) { s.enemy.hp = Math.min(s.enemy.maxHp, s.enemy.hp + p.value); } },
    shield_up: { onEnemyTurnStart(s, p) { s.enemy.block = Math.min(s.enemy.maxHp, s.enemy.block + p.value); } },
    thorns: { onPlayerAttackResolved(s, p, r) { if (r > 0) s.player.hp = Math.max(0, s.player.hp - p.value); } },
    flat_attack: { modifyAttackIntent(s, p, i) { i.value += p.value || 0; } },
    draw_penalty: { onEnemyTurnStart(s, p) { s.enemy.nextDrawPenalty = (s.enemy.nextDrawPenalty || 0) + (p.value || 1); } },
    hide_intent: {},
    extra_action: { getExtraActions(s, p) { return p.value || 1; } }
};
function getActiveEnemyPassives() { const list = []; if (state.enemy.passive) list.push(state.enemy.passive); for (const t of state.enemy.traits) if (t.active && t.passive) list.push(t.passive); return list; }
function runEnemyPassive(hook, ...args) { let res; for (const p of getActiveEnemyPassives()) { const h = ENEMY_PASSIVE_HANDLERS[p.type]; if (h && h[hook]) { const r = h[hook](state, p, ...args); if (r !== undefined) res = r; } } return res; }

/* ============================================================
 * 手牌布局与抽牌
 * ============================================================ */
const HAND_GAP = 8, HAND_MIN_STEP = 26;
function layoutHand() {
    const handEl = document.getElementById('spire-hand'); if (!handEl) return;
    const cards = handEl.querySelectorAll('.spire-card'); if (cards.length === 0) return;
    const containerW = handEl.clientWidth, cardW = cards[0].getBoundingClientRect().width || 90;
    if (cards.length * cardW + (cards.length - 1) * HAND_GAP <= containerW) { cards.forEach(c => c.style.marginLeft = ''); return; }
    const step = Math.max(HAND_MIN_STEP, (containerW - cardW) / (cards.length - 1));
    cards.forEach((c, i) => c.style.marginLeft = i === 0 ? '' : `${step - cardW}px`);
}
function drawToLimit(count) {
    let drawn = 0;
    while (drawn < count && state.hand.length < state.handLimit) {
        if (state.drawPile.length === 0) { if (state.playedPile.length === 0) break; state.drawPile = shuffle(state.playedPile); state.playedPile = []; }
        state.hand.push(state.drawPile.pop()); drawn++;
    }
}
function showMainMenu() { state = null; document.getElementById('main-menu').classList.remove('hidden'); document.getElementById('spire-select').classList.remove('active'); const midLog = document.getElementById('mid-strip-log'); if (midLog) midLog.innerHTML = ''; }
function matchesGlossary(e, q) { if (!q) return true; return (e.term||'').toLowerCase().includes(q) || (e.pinyin||'').toLowerCase().includes(q) || (e.abbr||'').toLowerCase().includes(q); }
function renderGlossary(query) { const body = document.getElementById('glossary-body'), q = (query || '').trim().toLowerCase(); const filtered = GLOSSARY_DATA.filter(e => matchesGlossary(e, q)); body.innerHTML = filtered.length === 0 ? '<div class="glossary-empty">没有匹配的词条</div>' : filtered.map(e => `<div class="glossary-entry"><div class="glossary-term">${e.term}</div><div class="glossary-def">${e.def}</div></div>`).join(''); }
function showGlossary() { const input = document.getElementById('glossary-search-input'); input.value = ''; renderGlossary(''); document.getElementById('glossary-modal').classList.add('active'); setTimeout(() => input.focus(), 50); }

/* ============================================================
 * 角色选择
 * ============================================================ */
function showCharacterSelect() {
    state = null;
    document.getElementById('spire-select').classList.add('active');
    buildCharWheel(); buildEnemyWheel();
    const charKeys = Object.keys(CHARACTER_LIBRARY); if (!selectedCharKey && charKeys.length > 0) selectedCharKey = charKeys[0];
    if (selectedCharKey) selectCharacter(selectedCharKey);
    const enemyKeys = Object.keys(ENEMY_LIBRARY); if (!selectedEnemyKey && enemyKeys.length > 0) selectedEnemyKey = enemyKeys[0];
    if (selectedEnemyKey) selectEnemy(selectedEnemyKey);
}
function buildCharWheel() { const container = document.getElementById('char-wheel'); container.innerHTML = ''; Object.keys(CHARACTER_LIBRARY).forEach(key => { const el = document.createElement('div'); el.className = 'spire-wheel-item'; el.dataset.key = key; el.textContent = CHARACTER_LIBRARY[key].name; el.addEventListener('click', () => selectCharacter(key)); container.appendChild(el); }); }
function buildEnemyWheel() { const container = document.getElementById('enemy-wheel'); container.innerHTML = ''; Object.keys(ENEMY_LIBRARY).forEach(key => { const el = document.createElement('div'); el.className = 'spire-wheel-item'; el.dataset.key = key; el.textContent = ENEMY_LIBRARY[key].name; el.addEventListener('click', () => selectEnemy(key)); container.appendChild(el); }); }
function selectCharacter(key) {
    selectedCharKey = key;
    document.querySelectorAll('#char-wheel .spire-wheel-item').forEach(el => el.classList.toggle('selected', el.dataset.key === key));
    const c = CHARACTER_LIBRARY[key]; document.getElementById('char-name-display').textContent = c.name;
    const pEl = document.getElementById('char-passive-display'); if (c.passiveName) { pEl.textContent = `被动：${c.passiveName}`; pEl.style.display = 'inline-block'; } else { pEl.style.display = 'none'; }
    document.getElementById('char-desc-display').textContent = c.description;
    document.getElementById('char-intro-display').textContent = c.intro || '';
    document.getElementById('char-stat-display').textContent = `HP ${c.maxHp}`; updateStartButton();
}
function selectEnemy(key) {
    selectedEnemyKey = key;
    document.querySelectorAll('#enemy-wheel .spire-wheel-item').forEach(el => el.classList.toggle('selected', el.dataset.key === key));
    const e = ENEMY_LIBRARY[key]; document.getElementById('enemy-name-display').textContent = e.name; document.getElementById('enemy-desc-display').textContent = e.description; document.getElementById('enemy-stat-display').textContent = `HP ${e.maxHp} · 行动上限 ${e.queueLimit}`; updateStartButton();
}
function updateStartButton() { const btn = document.getElementById('start-battle-btn'); if (!btn) return; if (selectedCharKey && selectedEnemyKey) { btn.style.opacity = '1'; btn.style.cursor = 'pointer'; btn.style.pointerEvents = 'auto'; } else { btn.style.opacity = '0.3'; btn.style.cursor = 'not-allowed'; btn.style.pointerEvents = 'none'; } }

/* ============================================================
 * 战斗开始
 * ============================================================ */
function startBattle(characterKey, enemyKey) {
    const c = CHARACTER_LIBRARY[characterKey], e = ENEMY_LIBRARY[enemyKey]; if (!c || !e) return;
    const p = c.passive || {};
    state = {
        character: c, characterKey: characterKey, enemyDef: e, enemyKey: enemyKey,
        player: { hp: c.maxHp, maxHp: c.maxHp, block: 0, queueLimitPenalty: 0, effects: [], chants: [] },
        enemy: { hp: e.maxHp, maxHp: e.maxHp, block: 0, baseQueueLimit: e.queueLimit, queueLimit: e.queueLimit, nextQueueLimitPenalty: 0, nextDrawPenalty: 0, intentPool: e.intentPool, passive: e.passive, attackGrowthStacks: 0, lastPlayerDamageTaken: 0, damageTakenThisTurn: 0, queue: [], debuffs: [], traits: (e.traits || []).map(t => Object.assign({}, t, { active: false })) },
        drawPile: [], hand: [], playedPile: [], queue: [], queueSnapshot: [],
        baseQueueLimit: BASE_QUEUE_LIMIT + (p.queueLimitBonus || 0), queueLimit: BASE_QUEUE_LIMIT + (p.queueLimitBonus || 0), handLimit: BASE_HAND_LIMIT + (p.handLimitBonus || 0),
        turn: 1, phase: 'building', currentCardRealDamage: 0, attacksThisTurn: 0, debugCountThisTurn: 0, specialPlayedThisTurn: 0,
        resolvingCard: null, resolvingCardUid: null, pendingChant: false, log: [], saidOnce: {}
    };
    initIntentSystem();
    const extra = runEnemyPassive('getExtraActions') || 0; if (extra > 0) { state.enemy.baseQueueLimit += extra; state.enemy.queueLimit += extra; }
    fillEnemyQueue(state.enemy.baseQueueLimit);
    state.drawPile = shuffle(c.deck.map(id => makeCard(id)));
    drawToLimit(BASE_DRAW_PER_TURN + (p.drawBonus || 0) - (p.drawPenalty || 0));
    if (p.type === 'matureHand') state.hand.forEach(card => card.states.newborn = true);
    runInsertCardPassive('turnStart');
    document.getElementById('spire-select').classList.remove('active');
    say('battleStart');
    render();
}

/* ============================================================
 * 出牌
 * ============================================================ */
function playCardFromHand(index) {
    hideCardTooltip(); if (state.phase !== 'building' || state.queue.length >= state.queueLimit) return logT('battle.unknownEffect', {type: '无法打出'});
    const card = state.hand[index]; if (!card) return;
    if (card.isChoice) return showChoiceModal(index, [{ label: '攻击 6', value: 'attack' }, { label: '防御 5', value: 'defend', className: 'defend' }], '祈愿');
    if (card.id === 'ignite' && state.enemy.traits.filter(t => !t.active).length > 0) {
        const opts = state.enemy.traits.filter(t => !t.active).map(t => ({ label: `激活「${t.name}」`, value: t.id }));
        opts.push({ label: '跳过', value: 'skip', className: 'skip' }); return showChoiceModal(index, opts, '激活敌方词条');
    }
    if (card.id === 'intent_control') {
        const opts = [
            { label: '禁行：攻击', value: 'atk' },
            { label: '禁行：增益', value: 'buff' },
            { label: '禁行：减益', value: 'debuff' }
        ];
        return showChoiceModal(index, opts, '抉择禁行类型');
    }
    doPlayCard(index);
}
function doPlayCard(index) {
    const sourceEl = document.querySelectorAll('#spire-hand .spire-card')[index]; const sourceRect = sourceEl ? sourceEl.getBoundingClientRect() : null;
    const card = state.hand.splice(index, 1)[0]; state.queue.push(card); render();
    if (sourceRect) animateCardFly(sourceRect, card.uid);
}
function animateCardFly(sourceRect, uid) {
    const targetEl = document.querySelector(`#stage-queue .queue-slot[data-uid="${uid}"]`); if (!targetEl) return;
    const targetRect = targetEl.getBoundingClientRect(); const clone = document.createElement('div'); clone.className = 'spire-card';
    clone.innerHTML = `<div class="name">${state.queue.find(c => c.uid === uid).name}</div>`;
    clone.style.cssText = `position:fixed;left:0;top:0;width:${sourceRect.width}px;height:${sourceRect.height}px;margin:0;pointer-events:none;z-index:9999;transform-origin:top left;transform:translate(${sourceRect.left}px,${sourceRect.top}px) scale(1);transition:transform 0.32s cubic-bezier(0.4,0,0.2,1);`;
    document.body.appendChild(clone); targetEl.style.visibility = 'hidden';
    const scale = Math.min(targetRect.width / sourceRect.width, targetRect.height / sourceRect.height);
    requestAnimationFrame(() => { clone.style.transform = `translate(${targetRect.left + targetRect.width/2 - (sourceRect.width*scale)/2}px, ${targetRect.top + targetRect.height/2 - (sourceRect.height*scale)/2}px) scale(${scale})`; });
    setTimeout(() => { clone.remove(); if (targetEl.parentNode) targetEl.style.visibility = 'visible'; }, 330);
}

let choiceTargetIndex = -1, choiceOptions = [];
function showChoiceModal(index, options, title) {
    choiceTargetIndex = index; choiceOptions = options; document.getElementById('choice-title').textContent = title || '抉择';
    const c = document.getElementById('choice-options'); c.innerHTML = '';
    options.forEach((opt, i) => { const b = document.createElement('div'); b.className = 'modal-btn'; b.style.display='block'; b.style.margin='6px 0'; b.style.textAlign='center'; b.textContent = opt.label; if (opt.className) b.classList.add(opt.className); b.addEventListener('click', () => handleChoice(i)); c.appendChild(b); });
    document.getElementById('choice-modal').classList.add('active');
}
function handleChoice(optIndex) {
    const opt = choiceOptions[optIndex]; document.getElementById('choice-modal').classList.remove('active');
    if (choiceTargetIndex < 0 || !opt) return;
    const card = state.hand[choiceTargetIndex]; if (!card) { choiceTargetIndex = -1; return; }
    if (card.isChoice) {
        card._wasChoice = true;
        if (opt.value === 'attack') { card.name = '攻击'; card.description = '造成 6 点伤害。'; card.effects = [{ type: 'damage', value: 6 }]; if (!card.tags.includes('attack')) card.tags.push('attack'); }
        else { card.name = '防御'; card.description = '获得 5 点防护。'; card.effects = [{ type: 'block', value: 5 }]; if (!card.tags.includes('buff')) card.tags.push('buff'); }
        card.isChoice = false;
    } else if (card.id === 'ignite' && opt.value !== 'skip') {
        card._activateTraitId = opt.value; card.effects.push({ type: 'damage', value: 4 }); card.effects.push({ type: 'activateTrait' });
    }
    else if (card.id === 'intent_control') {
        // === 新增：记录选择的禁行类型 ===
        card._controlType = opt.value;
    }
    const idx = choiceTargetIndex; choiceTargetIndex = -1; doPlayCard(idx);
}

/* ============================================================
 * 结算
 * ============================================================ */
async function resolveQueueAsync() {
    while (state.queue.length > 0) {
        const card = state.queue[0]; state.resolvingCard = card; state.resolvingCardUid = card.uid;
        render(); await sleep(450); logT('battle.playCard', { name: card.name }); state.currentCardRealDamage = 0;
        const isAtk = card.tags?.includes('attack'); if (card.tags?.includes('debug')) state.debugCountThisTurn++;
        for (const effect of card.effects) { const h = EFFECT_HANDLERS[effect.type]; if (h) await h(state, effect); else logT('battle.unknownEffect', { type: effect.type }); }
        if (isAtk) {
            state.attacksThisTurn++;
            if (state.character?.passive?.type === 'lifesteal') {
                const suppressed = state.player.effects.some(e => e.type === 'lifesteal_suppress');
                const cost = Math.floor(state.player.hp * state.character.passive.costPercent);
                const heal = state.currentCardRealDamage;
                if (suppressed) { state.player.hp = Math.max(0, state.player.hp - cost); state.player.block = Math.min(state.player.maxHp, state.player.block + heal); logT('battle.lifestealSuppress', { cost, heal }); }
                else { state.player.hp = Math.max(0, state.player.hp - cost + heal); logT('battle.lifesteal', { cost, heal }); }
            }
            if (state.currentCardRealDamage > 0) runEnemyPassive('onPlayerAttackResolved', state.currentCardRealDamage);
        }
        if (isSpecialCard(card)) state.specialPlayedThisTurn++;
        state.queue.shift(); if (!isSpecialCard(card)) { card.states = {}; const bt = CARD_LIBRARY[card.id]?.tags; if (bt) card.tags = [...bt]; state.playedPile.push(card); }
        state.resolvingCard = null; state.resolvingCardUid = null; render(); await sleep(220);
        if (state.player.hp <= 0) { state.phase = 'gameover'; logT('battle.playerDead'); say('death'); return; }
        if (state.enemy.hp <= 0) { state.phase = 'gameover'; logT('battle.enemyDead'); say('kill'); return; }
    }
    state.resolvingCard = null; state.resolvingCardUid = null;
}

async function enemyActAllAsync() {
    state.enemy.block = 0; runEnemyPassive('onEnemyTurnStart'); render(); await sleep(300);
    const { atkDown, blockDown } = getEnemyStatDown();
    for (const intent of state.enemy.queue.slice()) {
        if (state.player.hp <= 0) return;
        if (intent.type === 'attack') {
            const val = Math.max(0, intent.value - atkDown), times = intent.times || 1;
            for (let t = 0; t < times; t++) {
                if (state.player.hp <= 0) break;
                const pierce = runEnemyPassive('getPierceAmount', val) ?? 0; const blockable = val - pierce, absorbed = Math.min(state.player.block, blockable);
                state.player.block -= absorbed; const real = pierce + (blockable - absorbed); state.player.hp = Math.max(0, state.player.hp - real);
                logT('battle.enemyAttack', { real, absorbed }); if (real > 0) runEnemyPassive('onPlayerTakeRealDamage', real); render(); await sleep(500);
                if (state.player.hp > 0 && state.player.hp / state.player.maxHp <= 0.3) say('lowHp');
            }
        } else if (intent.type === 'buff') {
            const val = Math.max(0, intent.value - blockDown); state.enemy.block = Math.min(state.enemy.maxHp, state.enemy.block + val);
            logT('battle.enemyBlock', { val }); render(); await sleep(500);
        }
    }
    if (state.enemy.hp <= 0) return;
    runEnemyPassive('onEnemyTurnEnd');
    const penalty = state.enemy.nextQueueLimitPenalty; state.enemy.nextQueueLimitPenalty = 0;
    let limit = Math.max(0, state.enemy.baseQueueLimit - penalty); if (state.enemy.debuffs.some(d => d.type === 'frost')) limit = Math.max(0, limit - 1);
    limit += runEnemyPassive('getExtraActions') || 0;
    state.enemy.queueLimit = limit; fillEnemyQueue(limit);
}

function startNewTurn() {
    state.turn++; const p = state.character?.passive;
    if (p?.type !== 'blockPersist') state.player.block = 0;
    tickPlayerEffects(); tickEnemyDebuffs(); tickChants();
    state.queueLimit = Math.max(0, state.baseQueueLimit - (state.player.queueLimitPenalty || 0));
    state.player.queueLimitPenalty = 0; state.attacksThisTurn = 0; state.debugCountThisTurn = 0;
    state.enemy.damageTakenThisTurn = 0; state.specialPlayedThisTurn = 0;
    // 意图每回合 +1（封顶 5）
    if (p?.type === 'intent') setIntentCount(state.player.intent, getIntentCount(state.player.intent) + 1);
    if (p?.type === 'matureHand') for (const c of state.hand) if (c.states?.newborn) { delete c.states.newborn; c.states.mature = true; }
    let dc = BASE_DRAW_PER_TURN + (p?.drawBonus || 0) - (p?.drawPenalty || 0) - (state.enemy.nextDrawPenalty || 0); state.enemy.nextDrawPenalty = 0;
    drawToLimit(Math.max(0, dc));
    if (p?.type === 'matureHand') for (const c of state.hand) if (!c.states.mature && !c.states.newborn) c.states.newborn = true;
    runInsertCardPassive('turnStart');
}

async function resolveAndEndTurn() {
    if (state.phase !== 'building') return;
    while (state.hand.length > state.handLimit) { const si = state.hand.findIndex(c => isSpecialCard(c)); if (si >= 0) state.hand.splice(si, 1); else state.hand.pop(); }
    state.phase = 'resolving'; render(); hideCardTooltip(); await sleep(250);
    if (state.character?.passive?.type === 'adventure') {
        let a = 0, b = 0; for (const c of state.hand) { if (c.tags?.includes('attack')) a++; else if (c.tags?.includes('buff')) b++; }
        state.hand.forEach(c => { c.states = {}; state.playedPile.push(c); }); state.hand = [];
        if (a > 0) addTimedEffect('attackBonus', a * (state.character.passive.attackBonusPerCard || 2), 1); if (b > 0) state.player.block += b * (state.character.passive.blockPerCard || 3);
        render(); await sleep(350);
    }
    runDelayedCardEffects(); runInsertCardPassive('beforeResolve'); runAppendSpecialAttack(); snapshotQueuePositions(); render(); await sleep(300);
    await resolveQueueAsync(); if (state.phase === 'gameover') { render(); return; }
    await sleep(250); await enemyActAllAsync();
    if (state.player.hp <= 0 || state.enemy.hp <= 0) { state.phase = 'gameover'; render(); return; }
    await sleep(250); startNewTurn(); state.phase = 'building'; render();
}

/* ============================================================
 * 渲染
 * ============================================================ */
function render() {
    if (!state) return;
    const el = document.getElementById('turn-num'); if (el) el.textContent = state.turn;
    const el1 = document.getElementById('player-hp-fill'); if (el1) el1.style.width = (state.player.hp / state.player.maxHp * 100) + '%';
    const el2 = document.getElementById('player-hp'); if (el2) el2.textContent = state.player.hp;
    const el3 = document.getElementById('player-maxhp'); if (el3) el3.textContent = state.player.maxHp;
    const pB = document.getElementById('player-block'); if (pB) { pB.childNodes[pB.childNodes.length - 1].textContent = state.player.block; pB.classList.toggle('zero', state.player.block === 0); }
    const el4 = document.getElementById('enemy-hp-fill'); if (el4) el4.style.width = (state.enemy.hp / state.enemy.maxHp * 100) + '%';
    const el5 = document.getElementById('enemy-hp'); if (el5) el5.textContent = state.enemy.hp;
    const el6 = document.getElementById('enemy-maxhp'); if (el6) el6.textContent = state.enemy.maxHp;
    const eB = document.getElementById('enemy-block'); if (eB) { eB.childNodes[eB.childNodes.length - 1].textContent = state.enemy.block; eB.classList.toggle('zero', state.enemy.block === 0); }
    const el7 = document.getElementById('player-portrait-name'); if (el7) el7.textContent = state.character.name;
    const el8 = document.getElementById('enemy-portrait-name'); if (el8) el8.textContent = state.enemyDef.name;
    const rFx = (id, arr) => {
        const el = document.getElementById(id); if (!el) return; el.innerHTML = '';
        for (let i = 0; i < 4; i++) { const s = document.createElement('div'), f = arr[i]; if (f) { s.className = 'fx-slot ' + (f.cls || ''); s.title = f.title || ''; s.textContent = f.label.slice(0,2); } else s.className = 'fx-slot empty'; el.appendChild(s); }
    };
    const playerFx = [];
    // 意图
    if (state.character?.passive?.type === 'intent') {
        playerFx.push({ label: state.player.intent === 'attack' ? '攻' : '防', title: `${state.player.intent === 'attack' ? '攻击' : '防御'}意图 强度 ${getIntentCount(state.player.intent)}`, cls: 'intent' });
    }
    state.player.effects.forEach(e => {
        if (e.type === 'attackBonus') playerFx.push({ label: `攻+${e.value}`, title: `攻击 +${e.value}`, cls: 'atk' });
        else if (e.type.startsWith('debug')) playerFx.push({ label: `调+${e.value}`, title: `调试：${e.type}`, cls: 'debug' });
    });
    (state.player.chants || []).forEach(c => playerFx.push({ label: `吟${c.countdown}`, title: `吟诵：${c.payload?.type || ''}`, cls: 'debug' }));
    rFx('player-fx', playerFx);
    rFx('enemy-fx', state.enemy.debuffs.map(d => { if (d.type === 'frost') return { label: `霜${d.turnsLeft}`, title: `霜冻：行动上限 -1`, cls: 'frost' }; if (d.type === 'stat_down') return { label: `弱${d.value}`, title: `属性降低`, cls: 'stat' }; if (d.type === 'vuln') return { label: `伤+${d.value}`, title: `易伤`, cls: 'atk' }; return { label: '?', title: d.type }; }));
    const traitsEl = document.getElementById('enemy-traits'); if (traitsEl) traitsEl.innerHTML = state.enemy.traits.map(t => `<div class="trait-chip ${t.active ? 'active' : ''}" title="${t.description || ''}">${t.name}</div>`).join('');
    const hi = getActiveEnemyPassives().some(p => p.type === 'hide_intent'), { atkDown, blockDown } = getEnemyStatDown();
    const iBox = document.getElementById('enemy-intent'); if (iBox) { iBox.innerHTML = state.enemy.queue.length === 0 ? '<span class="intent-label">行动意图</span>' : state.enemy.queue.map(i => { if (i.type === 'attack') return `<span class="intent-chip">攻 ${hi?'?':Math.max(0,i.value-atkDown)}${i.times>1?'×'+i.times:''}</span>`; if (i.type === 'buff') return `<span class="intent-chip buff">盾 +${hi?'?':Math.max(0,i.value-blockDown)}</span>`; return `<span class="intent-chip">未知</span>`; }).join(''); }
    const stageEl = document.getElementById('stage-queue'); if (stageEl) { stageEl.innerHTML = state.queue.map(c => { const cls = ['queue-slot']; if (isSpecialCard(c)) cls.push('special'); if (c.uid === state.resolvingCardUid) cls.push('resolving'); return `<span class="${cls.join(' ')}" data-uid="${c.uid}">${c.name}</span>`; }).join(''); }
    const hEl = document.getElementById('spire-hand');
    if (hEl) {
        hEl.innerHTML = '';
        state.hand.forEach((card, i) => {
            const cardEl = document.createElement('div'); cardEl.className = 'spire-card'; cardEl.dataset.uid = card.uid;
            if (state.queue.length >= state.queueLimit || state.phase !== 'building') cardEl.classList.add('disabled');
            if (isSpecialCard(card)) cardEl.style.borderColor = '#e0a0a0';
            cardEl.innerHTML = `<div class="name">${card.name}</div>`;
            if (card.states?.newborn) cardEl.innerHTML += `<div class="card-badge newborn">新</div>`; else if (card.states?.mature) cardEl.innerHTML += `<div class="card-badge mature">熟</div>`; else if (card.states?.frostExtend) cardEl.innerHTML += `<div class="card-badge tag">降</div>`;
            if (card.tags?.includes('debug')) cardEl.innerHTML += `<div class="card-badge debug">调</div>`;
            if (!isTouchOnly) { cardEl.addEventListener('mouseenter', () => showCardTooltip(card, cardEl)); cardEl.addEventListener('mouseleave', hideCardTooltip); }
            cardEl.addEventListener('click', () => playCardFromHand(i)); hEl.appendChild(cardEl);
        }); layoutHand();
    }
    const dc = document.getElementById('draw-count'); if (dc) dc.textContent = state.drawPile.length;
    const rb = document.getElementById('resolve-btn'); if (rb) rb.disabled = state.phase !== 'building';
    const logEl = document.getElementById('mid-strip-log'); if (logEl) { logEl.innerHTML = state.log.slice(-60).map(l => `<div>${l}</div>`).join(''); logEl.scrollTop = logEl.scrollHeight; }
}

/* ============================================================
 * 弹窗
 * ============================================================ */
let searchCallback = null, searchSelected = null, discardCallback = null, discardSelected = [];
function openSearchModal(callback) {
    const grid = document.getElementById('search-grid'); if (!grid) { callback(null); return; } grid.innerHTML = ''; searchSelected = null;
    if (state.drawPile.length === 0) { callback(null); return; }
    state.drawPile.forEach(c => { const el = document.createElement('div'); el.className = 'search-item'; el.textContent = c.name; el.addEventListener('click', () => { grid.querySelectorAll('.search-item').forEach(x => x.classList.remove('selected')); el.classList.add('selected'); searchSelected = c; }); grid.appendChild(el); });
    searchCallback = callback; document.getElementById('search-modal').classList.add('active');
}
function openDiscardModal(count, callback) {
    const grid = document.getElementById('discard-grid'); if (!grid) { callback([]); return; } grid.innerHTML = ''; discardSelected = [];
    const req = document.getElementById('discard-required'); if (req) req.textContent = count;
    if (state.hand.length === 0) { callback([]); return; }
    state.hand.forEach(c => { const el = document.createElement('div'); el.className = 'search-item'; el.textContent = c.name; el.addEventListener('click', () => { const idx = discardSelected.indexOf(c); if (idx >= 0) { discardSelected.splice(idx, 1); el.classList.remove('selected'); } else if (discardSelected.length < count) { discardSelected.push(c); el.classList.add('selected'); } }); grid.appendChild(el); });
    discardCallback = callback; document.getElementById('discard-modal').classList.add('active');
}

/* ============================================================
 * 事件绑定
 * ============================================================ */
bindEvent('search-confirm', 'click', () => { document.getElementById('search-modal').classList.remove('active'); const cb = searchCallback, card = searchSelected; searchCallback = null; searchSelected = null; if (cb) cb(card); });
bindEvent('discard-confirm', 'click', () => { document.getElementById('discard-modal').classList.remove('active'); const cb = discardCallback, cards = discardSelected.slice(); discardCallback = null; discardSelected = []; if (cb) cb(cards); });
bindEvent('resolve-btn', 'click', resolveAndEndTurn);
bindEvent('restart-btn', 'click', () => { if (state?.phase !== 'resolving') { document.getElementById('mid-strip-log').innerHTML = ''; showCharacterSelect(); } });
bindEvent('log-btn', 'click', () => document.getElementById('log-panel').classList.toggle('open'));
bindEvent('log-panel-close', 'click', (e) => { e.stopPropagation(); document.getElementById('log-panel').classList.remove('open'); });
bindEvent('menu-fight', 'click', () => { document.getElementById('main-menu').classList.add('hidden'); showCharacterSelect(); });
bindEvent('back-to-menu-btn', 'click', showMainMenu);
bindEvent('menu-glossary', 'click', showGlossary);
bindEvent('glossary-search-input', 'input', (e) => renderGlossary(e.target.value));
bindEvent('glossary-close', 'click', () => document.getElementById('glossary-modal').classList.remove('active'));
bindEvent('draw-pile-btn', 'click', () => {
    if (!state) return;
    const rp = (id, arr) => { const el = document.getElementById(id); if (el) el.innerHTML = arr.length === 0 ? '<div style="color:#bbb;font-size:0.85em;">（空）</div>' : arr.map(c => `<span class="pile-item ${isSpecialCard(c)?'special':''}">${c.name}</span>`).join(''); };
    rp('pile-modal-draw', state.drawPile); rp('pile-modal-discard', state.playedPile); document.getElementById('pile-modal').classList.add('active');
});
bindEvent('pile-modal', 'click', (e) => { if (e.target.id === 'pile-modal') e.target.classList.remove('active'); });
bindEvent('stage-queue', 'click', (e) => {
    if (!state || state.phase !== 'building') return;
    const slot = e.target.closest('.queue-slot'); if (!slot) return;
    const idx = state.queue.findIndex(c => c.uid === parseInt(slot.dataset.uid)); if (idx < 0) return;
    const card = state.queue.splice(idx, 1)[0];
    if (card._wasChoice) { card.name = '祈愿'; card.description = '打出时选择：攻击 6，或防御 5。'; card.effects = []; card.isChoice = true; card.tags = card.tags.filter(t => t !== 'attack' && t !== 'buff'); delete card._wasChoice; }
    if (card._activateTraitId) { card.effects = card.effects.filter(e => e.type !== 'activateTrait'); const l = card.effects.map(e => e.type).lastIndexOf('damage'); if (l >= 0) card.effects.splice(l, 1); delete card._activateTraitId; }
    state.hand.push(card); render();
});
bindEvent('start-battle-btn', 'click', () => { if (selectedCharKey && selectedEnemyKey) startBattle(selectedCharKey, selectedEnemyKey); });
window.addEventListener('resize', () => { if (state) layoutHand(); });

/* ============================================================
 * 加载数据
 * ============================================================ */
Promise.all([
    fetch('data/ruogelike-card.json').then(r => r.json()),
    fetch('data/ruogelike-character.json').then(r => r.json()),
    fetch('data/ruogelike-enemy.json').then(r => r.json()),
    fetch('data/ruogelike-glossary.json').then(r => r.json()).catch(() => []),
    fetch('data/ruogelike-logs.json').then(r => r.json()).catch(() => ({}))
]).then(([c, ch, e, g, l]) => {
    CARD_LIBRARY = c; CHARACTER_LIBRARY = ch; ENEMY_LIBRARY = e; GLOSSARY_DATA = g || [];
    LOG = new Proxy(l || {}, {
        get(target, prop) {
            if (prop in target) {
                const val = target[prop];
                if (typeof val === 'object' && val !== null) {
                    return new Proxy(val, { get(t, p) { return p in t ? t[p] : `<缺少文本: ${String(prop)}.${String(p)}>`; } });
                }
                return val;
            }
            return `<缺少文本: ${String(prop)}>`;
        }
    });
    showMainMenu();
}).catch(err => {
    console.error(err); document.body.innerHTML = '<div style="padding:20px;">加载失败，请检查 JSON。</div>';
});