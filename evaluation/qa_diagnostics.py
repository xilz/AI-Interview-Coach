"""Local diagnostic views. Text is emitted only upon explicit request."""
from qa_units import ROLES, SKIP_REASONS, segment_transcript


def diagnostics(transcript, value, focus=None, radius=2, show_text=False):
    units = segment_transcript(transcript)
    owners = {unit.unit_id: [] for unit in units}
    groups = value.get('qa_pairs', []) if isinstance(value, dict) else []
    ranges = []
    if isinstance(groups, list):
        for group, pair in enumerate(groups):
            turns = pair.get('turns', []) if isinstance(pair, dict) else []
            if isinstance(turns, list):
                ranges.extend((group, turn, item) for turn, item in enumerate(turns))
    skipped = value.get('skipped', []) if isinstance(value, dict) else []
    if isinstance(skipped, list):
        ranges.extend((None, index, item) for index, item in enumerate(skipped))
    for group, turn, item in ranges:
        if not isinstance(item, dict):
            continue
        left, right = item.get('start_unit'), item.get('end_unit')
        if type(left) is not int or type(right) is not int or not 1 <= left <= right <= len(units):
            continue
        role = item.get('role')
        reason = item.get('reason')
        owner = {'group': group, 'turn_or_skip': turn, 'role': role if isinstance(role, str) and role in ROLES else None,
                 'start_unit': left, 'end_unit': right}
        if group is None:
            owner['skip_reason'] = reason if isinstance(reason, str) and reason in SKIP_REASONS else None
        for unit in range(left, right + 1):
            owners[unit].append(owner)
    conflicts = [unit for unit, claims in owners.items() if len(claims) > 1]
    centers = [focus] if focus is not None else conflicts
    return {'unit_count': len(units), 'multiply_claimed_units': conflicts,
            'unassigned_units': [unit for unit, claims in owners.items() if not claims],
            'units': [
                {'unit_id': unit.unit_id, 'source_start': unit.source_start, 'source_end': unit.source_end,
                 'assignments': owners[unit.unit_id], **({'original_text': unit.original_text} if show_text else {})}
                for unit in units if any(abs(unit.unit_id - center) <= radius for center in centers)
            ]}
