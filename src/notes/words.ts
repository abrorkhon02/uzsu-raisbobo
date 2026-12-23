// Whether the person's own words ask to forget everything Rais noted about them, in the languages he answers in.

const FORGET = /(?<!\p{L})(?:forget|delete|erase|remove|clear|wipe|vergiss|vergessen|l[öo]sch\p{L}*|entfern\p{L}*|забуд\p{L}*|удали\p{L}*|сотри\p{L}*|очисти\p{L}*|unut\p{L}*|o[‘'ʻ’`]?chir\p{L}*|tozala\p{L}*|унут\p{L}*|ўчир\p{L}*|тозала\p{L}*)(?!\p{L})/iu;
const ALL = /(?<!\p{L})(?:all|everything|every|whole|entire|alle[sn]?|ganze\p{L}*|komplett\p{L}*|вс[её]|всю|весь|hamma\p{L}*|barcha\p{L}*|ҳамма\p{L}*|барча\p{L}*)(?!\p{L})/iu;

export const asksToForgetAll = (words: string): boolean => FORGET.test(words) && ALL.test(words);
