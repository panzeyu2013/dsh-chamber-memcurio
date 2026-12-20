import { createHash } from "node:crypto";
import { citationLineFilename, parseMemoryGroups } from "./capacity.js";
export function fingerprint(text) {
    return createHash("sha256").update(text.trim()).digest("hex");
}
/** These anchors can veto or quarantine a model choice. They never authorize
 * a replacement. Unknown subjects and ambiguous values must not be joined by
 * an embedding, word frequency, or the fact they share a working directory. */
const attributes = [
    ["retention", /保留期|保留.*(?:天|周|月|年)|\bretention\b/i],
    ["deadline", /时限|截止|响应时间|\b(?:deadline|latency|timeout)\b/i],
    ["appearance", /配色|背景|白底|黑底|主题|颜色|\b(?:colou?r|theme|palette|background)\b/i],
    ["format", /格式|压成|交付文件|交付文档|发布包|\b(?:formats?|zip|pdf|markdown|html|plain text)\b/i],
    ["address", /地址|寄往|寄到|送到|发票|账单|\b(?:addresses|address|invoices?|billing|shipments?)\b/i],
    ["contact", /联络|联系|故障|报警|发短信|打电话|\b(?:notifications?|alerts?|contact|incidents?)\b/i],
    ["schedule", /会议|预约|\b(?:appointments?|meetings?)\b/i],
];
export function anchors(text) {
    const clean = text.replace(/^(?:从现在起|今后|以后|请将|请把|请|将|把|(?:always |now |from now on,? |deliver |use |for |the |project )+)/i, "");
    const property = attributes.find(([, pattern]) => pattern.test(text))?.[0] ?? "";
    const chinese = clean.match(/^([\p{Script=Han}\w-]{1,20}?)(?:项目|团队|的|今后|以后|默认|统一|每个月|从今天|遇到|发布包)/u)?.[1];
    const named = clean.match(/^([A-Z][\w-]{1,48})(?:'s|’s)?(?:\s|项目|团队)/)?.[1];
    const subject = (chinese ?? named ?? "").toLowerCase();
    return { subject, property };
}
// A property is not a unique address. Restrict period words to report
// names: changing how often a meeting occurs is a change of value.
const periods = [
    /日报|每日(?:报告|报表)|\bdaily reports?\b/i,
    /周报|周度(?:报告|报表)|\bweekly reports?\b/i,
    /月报|月度(?:报告|报表)|\bmonthly reports?\b/i,
    /季报|季度(?:报告|报表)|\bquarterly reports?\b/i,
    /年报|年度(?:报告|报表)|\b(?:annual|yearly) reports?\b/i,
];
const environments = [
    /生产环境|线上环境|\bprod(?:uction)?\b/i,
    /预发(?:布)?环境|\bstaging\b/i,
    /测试环境|\btest environment\b/i,
    /开发环境|\bdev(?:elopment)? environment\b/i,
];
function qualifiers(text) {
    const found = (patterns) => patterns.flatMap((pattern, i) => pattern.test(text) ? [i] : []);
    // Scope can itself be the value being set. Do not veto a switch of
    // deployment target or incident priority as if it concerned two rules.
    const target = /部署到|部署目标|目标环境|环境(?:是|设为|改为)|\b(?:deploy(?:ment)? (?:to|target)|target environment)\b/i.test(text);
    const priority = /(?:优先级|故障等级|严重级别|\b(?:priority|severity)\b)[^\n。.,，]{0,12}(?:是|为|[:=]|\bis\b|\bto\b)\s*(?:now\s+)?(?:p|sev)[ -]?\d/i.test(text);
    const severity = priority ? [] : [...text.matchAll(/(?<![a-z0-9_])(?:p|sev)[ -]?(\d{1,2})(?![a-z0-9_])/gi)]
        .map(match => match[0].toLowerCase().replace(/[ -]/g, ""));
    return [found(periods), target ? [] : found(environments), [...new Set(severity)].sort()].map(group => group.join(","));
}
/** Explicitly different qualifiers veto a replacement. Incomplete or
 * compound scopes must not force a replacement or quarantine on their own. */
function compareQualifiers(before, after) {
    const a = qualifiers(before), b = qualifiers(after);
    if (a.some((value, i) => value && b[i] && value !== b[i]))
        return "different";
    if (a.some((value, i) => value !== b[i] || value.includes(",")))
        return "uncertain";
    return "same";
}
export function signalsRevision(text) {
    return /作废|取代|今后|以后|改用|改成|改为|废止|切回|不再|替换|\b(?:instead|replace|now|no longer|from now on)\b/i.test(text);
}
/** A marked correction with a known entity and attribute must be resolved
 * explicitly. Use this only as a guard; it is never a proof of replacement. */
export function correctionTarget(before, after) {
    const a = anchors(before), b = anchors(after);
    return before !== after && !!a.subject && a.subject === b.subject && !!a.property && a.property === b.property &&
        signalsRevision(after) && compareQualifiers(before, after) === "same";
}
export function incompatible(a, b, strict = false) {
    const left = anchors(a), right = anchors(b);
    if (left.subject && right.subject && left.subject !== right.subject)
        return true;
    if (left.property && right.property && left.property !== right.property)
        return true;
    if (compareQualifiers(a, b) === "different")
        return true;
    if (!strict || (left.subject && left.subject === right.subject))
        return false;
    const tokens = (s) => s.toLowerCase().match(/[a-z0-9_-]{3,}|(?=[\p{Script=Han}]{2})[\p{Script=Han}]/gu) ?? [];
    const overlap = new Set(tokens(a));
    return !tokens(b).some(t => overlap.has(t) && !/^(?:the|always|default|now|from|use|for|project|are|will)$/.test(t));
}
export function taskSections(text) {
    const sections = text.split(/(?=^## Task \d+\b)/m);
    let start = 1;
    return sections.map(body => {
        const lines = body.split("\n");
        const first = start;
        start += lines.length - 1;
        const citations = [...new Set(lines.flatMap(line => citationLineFilename(line) ?? []))];
        return { body, first, last: start - Number(body.endsWith("\n")), citations };
    });
}
/** A task's explicit citations take precedence over the coarse group range.
 * Never guess a mapping for text outside a task or a legacy shared paragraph. */
export function removeUnsupported(book, removed, sources) {
    const before = parseMemoryGroups(book);
    let next = book;
    for (const group of before.groups) {
        if (!group.citations.some(name => removed.has(name)) || group.citations.every(name => removed.has(name)))
            continue;
        const sections = taskSections(group.text);
        const kept = sections.map(section => {
            const refs = section.citations.length ? section.citations : group.citations;
            if (!refs.some(name => removed.has(name)))
                return section.body;
            if (section.body.startsWith("## Task ") && refs.every(name => removed.has(name)))
                return "";
            // Legacy shared citations have no per-line ownership. Only remove
            // assertions supported solely by the purged source, preserving other text.
            return section.body.split("\n").filter(line => {
                if (!/^\s*[-*]\s+/.test(line) || citationLineFilename(line))
                    return true;
                const value = line.trim().replace(/^[-*]\s+/, "");
                const supporting = refs.filter(name => sources.get(name)?.has(value));
                return !supporting.length || supporting.some(name => !removed.has(name));
            }).join("\n");
        }).join("");
        next = next.replace(group.text, () => kept);
    }
    return next;
}
