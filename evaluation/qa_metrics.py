"""Score source positions independently of structured-output validity."""
from collections import Counter
from math import comb


def semantic_scores(transcript, groups, reference):
    expected = {}
    observed = {}
    for target, spans in [(expected, reference), (observed, [
        span | {'group': index} for index, group in enumerate(groups, 1) for span in group
    ])]:
        for span in spans:
            for offset in range(span['start'], span['end']):
                if not transcript[offset].isspace():
                    target[offset] = (span['role'], span['group'])
    expected_qa = {offset for offset, (_, group) in expected.items() if group is not None}
    comparable = expected_qa & observed.keys()
    gold_pairs = Counter(expected[offset][1] for offset in expected_qa)
    actual_pairs = Counter(group for _, group in observed.values())
    matched_pairs = Counter((expected[offset][1], observed[offset][1]) for offset in comparable)
    denominator = sum(comb(count, 2) for count in gold_pairs.values()) + sum(comb(count, 2) for count in actual_pairs.values())
    return {
        'role_accuracy': sum(observed.get(offset, ('skipped', None))[0] == role
                             for offset, (role, _) in expected.items()) / len(expected) if expected else None,
        'grouping_pairwise_f1': (2 * sum(comb(count, 2) for count in matched_pairs.values()) / denominator
                                 if denominator else float(expected_qa == observed.keys())),
        'reference_qa_coverage': len(comparable) / len(expected_qa) if expected_qa else None,
    }
