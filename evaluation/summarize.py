"""Local CSV validation and dimension means; standard library only."""
import csv
import sys
from collections import Counter

DIMENSIONS = ['accuracy', 'groundedness', 'actionability', 'readability', 'personalization']

def summarize(path):
    with open(path, encoding='utf-8-sig', newline='') as file:
        rows = list(csv.DictReader(file))
    seen = set()
    for line, row in enumerate(rows, 2):
        key = (row['sample_id'], row['evaluation_target'])
        if not key[0] or key[1] not in ('feedback', 'answer_refinement') or key in seen:
            raise ValueError(f'第{line}行：样本ID/评估对象无效或重复')
        seen.add(key)
        for d in DIMENSIONS:
            if row[d] and row[d] not in ('1', '2', '3', '4', '5'):
                raise ValueError(f'第{line}行 {d} 必须为空或1–5整数')
    for target in ('feedback', 'answer_refinement'):
        selected = [r for r in rows if r['evaluation_target'] == target]
        print(f'\n{target}: {len(selected)} 条记录')
        for d in DIMENSIONS:
            scores = [int(r[d]) for r in selected if r[d]]
            print(f'{d}: mean={sum(scores)/len(scores):.2f}, n={len(scores)}, <=2={sum(s <= 2 for s in scores)}' if scores else f'{d}: 未评分，n=0')
        tags = Counter(tag.strip() for r in selected for tag in r.get('issue_tags', '').split(';') if tag.strip())
        print('问题标签频次:', dict(tags))
    for sample in sorted({r['sample_id'] for r in rows}):
        if sum(r['sample_id'] == sample for r in rows) != 2:
            print(f'提醒：{sample} 缺少配对评分记录')

if __name__ == '__main__':
    try:
        summarize(sys.argv[1])
    except (IndexError, ValueError, KeyError, OSError) as error:
        sys.exit(f'用法：python3 evaluation/summarize.py 评分文件.csv\n错误：{error}')
