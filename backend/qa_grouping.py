"""Source-backed question groups. Role confidence is inference, never verification."""
import re

GROUPING_INSTRUCTIONS = '''
角色与问题组协议（优先于旧格式示例）：ASR可能只有纯文本，无可靠speaker标签。不要按Speaker 0/1或问号机械分角色，结合整段提问/回应行为；候选人的反问不当作面试官问题。无法可靠判断时speakers角色用unknown。
无speaker标签时speakers使用{"unlabeled":"unknown"}，不要伪造声纹身份。
qa_pairs每项必须增加role_status（inferred或uncertain）、subtopics（字符串数组）、turns（按原始顺序的数组）。每个turn包含role（interviewer/candidate/unknown）、quote（转录中逐字连续片段）、start（该quote在转录中的零基字符偏移，Python字符计数）。不得伪造或重写quote。
同一主题连续追问合并为一组：例如Vite使用、Webpack基础、Vite插件、构建配置、插件机制可合并；不同主题必须另组，不能把相隔的同主题问题跨主题拼接。主question为忠实的简洁概括，subtopics保留细分主题。turns保留每条原始追问及回答与顺序。
answer仅汇集本组candidate发言；不把面试官的提示、问题或讲解当候选人知识。角色不明的片段标unknown，整组role_status=uncertain。否定、没有做过、不知道、不确定和犹豫必须保留，不编造经验或补齐知识。只允许轻量移除独立的嗯、呃等填充词，不能随意删除“这个”等有语义词。原始quote不清洗。
'''

def clean_display(text):
    return re.sub(r'(^|[\s，,。])(?:(?:嗯+|呃+|哦+)[，,\s]*)+', r'\1', text).strip()

def prepare_groups(extracted, transcript):
    groups = []
    previous_end = 0
    for source in extracted['qa_pairs']:
        pair = dict(source)
        turns = pair.get('turns')
        if not isinstance(turns, list) or not turns:
            # Legacy model output is readable, but cannot establish role ownership.
            pair.update(role_status='uncertain', answer='', source_answer=source['answer'], turns=[], subtopics=[])
        else:
            end = previous_end
            uncertain = pair.get('role_status') != 'inferred'
            for turn in turns:
                if not isinstance(turn, dict) or turn.get('role') not in ('candidate', 'interviewer', 'unknown'):
                    raise ValueError('无效的原始对话角色')
                quote, start = turn.get('quote'), turn.get('start')
                if not isinstance(quote, str) or not quote or type(start) is not int or start < end or transcript[start:start+len(quote)] != quote:
                    raise ValueError('原始对话必须按顺序匹配转录位置')
                end = start + len(quote)
                uncertain |= turn['role'] == 'unknown'
            previous_end = end
            if not any(t['role'] == 'interviewer' for t in turns):
                uncertain = True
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
            item = {'summary': '说话人归属不确定，暂不评价候选人的回答。', 'strengths': [], 'improvements': [], 'dimensions': {}}
        merged.append({**item, **pair})
    return {**analysis, 'qa_analysis': merged}
