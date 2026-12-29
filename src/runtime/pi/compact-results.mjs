// What a tool result says to the model, in fewer words. Every fact stays; only its repetition goes.
// The tool's details keep the full value for the host.

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Fields that mark how a list was made. They are nearly always the same for every item, so they are said once.
const LIST_MARKS = new Set(["candidate_scope", "identity_status", "explicit_skips", "year_explicit_skips", "rediscovery_signal",
  "historical_return_signal", "representative_signal", "sequence_signal"]);
// A count that is another one again says so instead of repeating the number.
const SAME_COUNTS = [["engaged_play_count", "play_count"], ["year_engaged_play_count", "year_play_count"]];

function sharedMarks(items) {
  if (items.length < 2 || !items.every(isPlainObject)) return null;
  const shared = {};
  for (const key of Object.keys(items[0])) {
    if (LIST_MARKS.has(key) && items.every((item) => item[key] === items[0][key])) shared[key] = items[0][key];
  }
  for (const [key, other] of SAME_COUNTS) {
    if (items.every((item) => item[key] !== undefined && item[key] === item[other])) shared[key] = `same as ${other}`;
  }
  return Object.keys(shared).length ? shared : null;
}

/** The value with what every item of a list shares moved beside the list, as same_for_all_<list>. */
export function withoutRepetition(value) {
  if (Array.isArray(value)) return value.map(withoutRepetition);
  if (!isPlainObject(value)) return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    const shared = Array.isArray(child) ? sharedMarks(child) : null;
    if (!shared) { result[key] = withoutRepetition(child); continue; }
    result[`same_for_all_${key}`] = shared;
    result[key] = child.map((item) => withoutRepetition(Object.fromEntries(Object.entries(item).filter(([name]) => !Object.hasOwn(shared, name)))));
  }
  return result;
}

// Lists that run by year keep their latest entries; the others are ranked and keep their first.
const BY_YEAR = new Set(["history_arc", "year_transitions", "seasons"]);

function shortened(value, most) {
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    Array.isArray(child) && key !== "limitations" ? BY_YEAR.has(key) ? child.slice(-most) : child.slice(0, most) : shortened(child, most)]));
}

/** A profile summary that fits: a long history has more years, seasons and names than one result may carry. */
export function summaryWithin(summary, maximumBytes) {
  const whole = withoutRepetition(summary);
  const fits = (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= maximumBytes;
  if (fits(whole)) return whole;
  for (const most of [8, 6, 5, 4, 3, 2, 1]) {
    const short = { ...withoutRepetition(shortened(summary, most)), shortened: `Each list is cut to ${most}. moondog_profile_explore has the rest.` };
    if (fits(short)) return short;
  }
  return whole;
}

/** What Moondog can do, by state. The tools on offer already carry their own descriptions. */
export function capabilityText(status) {
  const enabled = {}, unavailable = {};
  for (const { id, state, effect, description, agent_tool: tool, blocked_by: reason } of status.capabilities) {
    if (state === "enabled") (enabled[effect] ??= []).push(tool?.label ?? id);
    else (unavailable[reason ?? state] ??= []).push(`${tool?.label ?? id}: ${description}`);
  }
  return { enabled, unavailable };
}

/** A choice between fixed words as one enum: shorter for the model, and a wrong word is answered with the whole list. */
export function withPlainChoices(schema) {
  if (Array.isArray(schema)) return schema.map(withPlainChoices);
  if (!isPlainObject(schema)) return schema;
  const { anyOf, ...rest } = schema;
  if (Array.isArray(anyOf) && anyOf.length > 1 &&
      anyOf.every((choice) => choice.type === "string" && typeof choice.const === "string" && Object.keys(choice).length === 2)) {
    return { type: "string", enum: [...new Set(anyOf.map((choice) => choice.const))], ...rest };
  }
  return Object.fromEntries(Object.entries(schema).map(([key, child]) => [key, withPlainChoices(child)]));
}
