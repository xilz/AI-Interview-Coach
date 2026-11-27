"""Source-backed question groups. Role confidence is inference, never verification."""
import logging
import re

logger = logging.getLogger(__name__)

GROUPING_INSTRUCTIONS = '''
角色与问题组协议：没有音频级说话人标签时，speakers 使用 {"unlabeled":"unknown"}。这只描述标签缺失。仍须从文本语义推断每个 turn 的角色：看提问意图、紧邻回应、第一人称经历与上下文，避免按问号或机械轮流判定。候选人的反问依然是候选人发言；“没有做过”“不确定”和补充说明也可以是明确的候选人回答。
当提问和回应关系明确时，turn 标为 interviewer/candidate，组标 inferred。inferred 表示语义推断，身份仍未经独立验证。仅当上下文确有角色歧义时用 unknown 和 uncertain。回答内容不确定与角色归属不确定是两回事。
qa_pairs每项必须增加role_status（inferred或uncertain）、subtopics（字符串数组）、turns（按原始顺序的数组）。每个turn包含role（interviewer/candidate/unknown）、quote（转录中逐字连续片段）。原始偏移由服务端计算。重复短句如无法用前后已引用的对白唯一定位，请连同同一说话人的相邻原话引用。不得伪造或重写quote，保留标点。所有组及组内turn按转录顺序输出，引用不得重叠。
按考察主题分组。同一主题连续追问优先合并；不同主题必须另组。一个主题的工具使用、选型理由和配置追问都可属于同一组。例如“用过什么构建工具？”→“为什么用 Vite？”→“配置过代码分割吗？”归为 Vite 使用、选型和配置一组；随后转到 React Hooks 时新建一组。主 question 用简洁主题概括，subtopics 写子主题；turns 完整保留所有原话与顺序，包括否定回答。
answer仅汇集本组candidate发言；不把面试官的提示、问题或讲解当候选人知识。角色不明的片段标unknown，整组role_status=uncertain。否定、没有做过、不知道、不确定和犹豫必须保留，不编造经验或补齐知识。只允许轻量移除独立的嗯、呃等填充词，不能随意删除“这个”等有语义词。原始quote不清洗。
'''

def clean_display(text):
    return re.sub(r'(^|[\s，,。])(?:(?:嗯+|呃+|哦+)[，,\s]*)+', r'\1', text).strip()

def _alignment_error(category, group, index, hint, expected, previous_end, exists, ambiguous):
    logger.warning(
        'Turn alignment failed category=%s group=%d turn=%d actual_start=%s '
        'expected_start=%s previous_end=%d substring_exists=%s ambiguous=%s',
        category, group, index, hint if type(hint) is int else None,
        expected, previous_end, exists, ambiguous,
    )
    raise ValueError('原始对话必须按顺序匹配转录位置')


def _align_turns(pairs, transcript):
    # Exact offsets from older extractors can anchor repeated quotations.
    pending = []
    for group, pair in enumerate(pairs):
        turns = pair.get('turns')
        if not isinstance(turns, list):
            continue
        for index, turn in enumerate(turns):
            if not isinstance(turn, dict) or turn.get('role') not in ('candidate', 'interviewer', 'unknown'):
                logger.warning('Turn alignment failed category=invalid_role group=%d turn=%d', group, index)
                raise ValueError('无效的原始对话角色')
            quote, hint = turn.get('quote'), turn.get('start')
            anchor = (type(hint) is int and hint >= 0 and isinstance(quote, str)
                      and transcript.startswith(quote, hint))
            quote = (quote if anchor else quote.strip()) if isinstance(quote, str) else ''
            pending.append((group, index, turn, quote, hint, anchor))

    earliest = []
    previous_start = previous_end = 0
    for group, index, turn, quote, hint, anchor in pending:
        start = (hint if anchor else transcript.find(quote, previous_end)) if quote.strip() else -1
        if start < previous_end:
            first = transcript.find(quote) if quote.strip() else -1
            last_before = transcript.rfind(quote, 0, previous_end + len(quote) - 1) if first >= 0 else -1
            prior = hint if anchor and start >= 0 else last_before
            category = ('missing_text' if first < 0 else
                        'overlap' if prior >= 0 and prior + len(quote) > previous_start else 'out_of_order')
            _alignment_error(category, group, index, hint, first if first >= 0 else None,
                             previous_end, first >= 0, False)
        earliest.append(start)
        previous_start = start
        previous_end = start + len(quote)

    # An unanchored match is unique only if its earliest and latest possible starts agree.
    next_start = len(transcript)
    latest_starts = []
    for _, _, _, quote, hint, anchor in reversed(pending):
        next_start = hint if anchor else transcript.rfind(quote, 0, next_start)
        latest_starts.append(next_start)

    aligned = [[] for _ in pairs]
    previous_end = 0
    for (group, index, turn, quote, hint, _), start, latest in zip(pending, earliest, reversed(latest_starts)):
        if latest != start:
            _alignment_error('ambiguous_match', group, index, hint, start, previous_end, True, True)
        aligned[group].append({**turn, 'quote': quote, 'start': start})
        previous_end = start + len(quote)
    return aligned


def prepare_groups(extracted, transcript):
    groups = []
    pairs = extracted['qa_pairs']
    for source, turns in zip(pairs, _align_turns(pairs, transcript)):
        pair = dict(source)
        if not isinstance(turns, list) or not turns:
            # Legacy model output is readable, but cannot establish role ownership.
            pair.update(role_status='uncertain', answer='', source_answer=source['answer'], turns=[], subtopics=[])
        else:
            pair['turns'] = turns
            roles = {turn['role'] for turn in turns}
            uncertain = (pair.get('role_status') not in (None, 'inferred')
                         or roles != {'interviewer', 'candidate'})
            pair['role_status'] = 'uncertain' if uncertain else 'inferred'
            pair['answer'] = '\n'.join(clean_display(t['quote']) for t in turns if t['role'] == 'candidate') if not uncertain else ''
            pair['source_answer'] = '\n'.join(t['quote'] for t in turns if t['role'] == 'candidate')
            pair['subtopics'] = [t for t in pair.get('subtopics', []) if isinstance(t, str)]
        groups.append(pair)
    return {**extracted, 'qa_pairs': groups}

def attach_groups(analysis, groups):
    # Model must return one analysis per supplied, confidently inferred group.
    known = [p for p in groups if p['role_status'] == 'inferred' and p['answer'].strip()]
    items = analysis['qa_analysis']
    if len(items) != len(known):
        raise ValueError('逐题分析数量与可靠问题组不一致')
    merged, index = [], 0
    for pair in groups:
        if pair in known:
            item = items[index]; index += 1
        else:
            item = {'summary': '缺少可评价的候选人回答，暂不评价。', 'strengths': [], 'improvements': [], 'dimensions': {}}
        merged.append({**item, **pair})
    return {**analysis, 'qa_analysis': merged}
