#!/usr/bin/env python3
"""Compare historical app estimates with later source-backed line colors."""

import argparse
from collections import Counter, defaultdict
from functools import cache
import json
from math import dist
import re
import subprocess


CATALOGUE = 'data/national-line-colors.json'
EVIDENCE = 'data/national-line-color-evidence.json'
THRESHOLDS = (5, 10, 15, 20)
FIXED_STATUSES = {
    'foreign_operator', 'postauto_standard', 'cableway_standard', 'funicular_standard',
    'rail_category_neutral', 'named_ship_neutral', 'temporary_replacement_neutral',
}
OFFICIAL_STATUSES = {'official_badge', 'official_hrdf', 'zvv_gtfs', 'vbz_catalog'}


def git(*args):
    return subprocess.check_output(['git', *args], text=True)


@cache
def evidence_at(revision):
    return json.loads(git('show', f'{revision}:{EVIDENCE}'))['years']


def catalogue_at(revision):
    catalogue = json.loads(git('show', f'{revision}:{CATALOGUE}'))
    for year, agencies in catalogue['years'].items():
        for agency, modes in agencies.items():
            for mode, routes in modes.items():
                for route, entry in routes.items():
                    yield (year, agency, mode, route, entry['line']), entry


def route_history(revisions):
    history = defaultdict(list)
    for revision in revisions:
        for identity, entry in catalogue_at(revision):
            snapshots = history[identity]
            if not snapshots or snapshots[-1][1] != entry:
                snapshots.append((revision, entry))
    return history


def is_pair(colors):
    return isinstance(colors, list) and len(colors) == 2 and all(
        re.fullmatch(r'#[0-9A-Fa-f]{6}', color) for color in colors
    )


def has_local_palette(entry):
    return any(entry.get(key) for key in ('colorsByDestination', 'colorsByBoardingStopId', 'replacementWindows'))


@cache
def cielab(color):
    srgb = [int(color[i:i+2], 16) / 255 for i in (1, 3, 5)]
    r, g, b = [value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4 for value in srgb]
    xyz = (
        (0.4124564*r + 0.3575761*g + 0.1804375*b) / 0.95047,
        0.2126729*r + 0.7151522*g + 0.0721750*b,
        (0.0193339*r + 0.1191920*g + 0.9503041*b) / 1.08883,
    )
    x, y, z = [value ** (1/3) if value > (6/29) ** 3 else value / (3 * (6/29) ** 2) + 4/29 for value in xyz]
    return 116*y - 16, 500*(x-y), 200*(y-z)


def source(revision, identity, status):
    year, _, _, route, _ = identity
    table = evidence_at(revision).get(year, {})
    if status == 'estimated':
        proof = table.get('color_estimates', {}).get(route) or table.get('additional_route_sources', {}).get(route, {})
    else:
        proof = table.get('additional_route_sources', {}).get(route, {})
    return {key: proof[key] for key in ('type', 'url', 'document_sha256', 'sha256') if key in proof}


def reading(revision, entry, identity, target_colors):
    colors = [value.upper() for value in entry['colors']]
    differences = [dist(cielab(estimate), cielab(actual)) for estimate, actual in zip(colors, target_colors)]
    return {
        'commit': revision, 'colors': colors, 'delta_e76': [round(value, 4) for value in differences],
        'source': source(revision, identity, entry['status']),
    }


def source_relation(estimate, confirmation):
    left, right = estimate['source'], confirmation['source']
    left_hash = left.get('document_sha256', left.get('sha256'))
    right_hash = right.get('document_sha256', right.get('sha256'))
    if left_hash and left_hash == right_hash:
        return 'same_document_hash'
    if left.get('url') and left['url'] == right.get('url'):
        return 'same_source_url'
    return 'different_source_urls' if left.get('url') and right.get('url') else 'source_url_undocumented'


def evaluate(history, current):
    cases = defaultdict(list)
    excluded = Counter()
    for identity, snapshots in sorted(history.items()):
        estimate_positions = [i for i, (_, entry) in enumerate(snapshots) if entry['status'] == 'estimated' and is_pair(entry.get('colors'))]
        if not estimate_positions:
            continue
        terminal = current.get(identity, {})
        status = terminal.get('status')
        if status not in OFFICIAL_STATUSES:
            if status is None:
                reason = 'removed_from_reference_catalogue'
            elif status in FIXED_STATUSES:
                reason = 'fixed_policy'
            else:
                reason = 'still_uncertain'
            excluded[reason] += 1
            continue
        candidate_colors = terminal.get('colors')
        if not is_pair(candidate_colors) or has_local_palette(terminal):
            excluded['nonuniform_or_missing_palette'] += 1
            continue
        gold = tuple(value.upper() for value in candidate_colors)
        confirmation_snapshot = next((
            (commit, entry) for commit, entry in snapshots[estimate_positions[-1] + 1:]
            if entry['status'] in OFFICIAL_STATUSES and entry.get('colors') == candidate_colors
            and not has_local_palette(entry)
        ), None)
        if confirmation_snapshot is None:
            excluded['lack_of_later_confirmation'] += 1
            continue
        confirmation_rev, confirmation = confirmation_snapshot
        confirmation = reading(confirmation_rev, confirmation, identity, gold)
        if not confirmation['source'].get('url') or 'operator_to_verify' in confirmation['source'].get('type',''):
            excluded['confirmation_source_or_operator_not_documented'] += 1
            continue
        first_rev, first = snapshots[estimate_positions[0]]
        last_rev, last = snapshots[estimate_positions[-1]]
        if has_local_palette(first) or has_local_palette(last):
            excluded['nonuniform_or_missing_palette'] += 1
            continue
        first = reading(first_rev, first, identity, gold)
        last = reading(last_rev, last, identity, gold)
        year, operator, mode, route, line = identity
        mode_group = mode if mode == '401' else str(int(mode) // 100 * 100)
        cases[(year, operator, mode_group, line, gold)].append({
            'route': route, 'gtfs_mode': mode, 'first_estimate': first, 'last_estimate': last,
            'confirmation': confirmation, 'last_estimate_source_relation': source_relation(last, confirmation),
        })
    return cases, excluded


def scores(cases, window):
    pairs = [[route[window] for route in rows] for rows in cases]
    distances = [[score['delta_e76'] for score in case] for case in pairs]
    return {
        'cases': len(pairs),
        'both_exact': sum(all(value == [0, 0] for value in case) for case in distances),
        'background_exact': sum(all(value[0] == 0 for value in case) for case in distances),
        'foreground_exact': sum(all(value[1] == 0 for value in case) for case in distances),
        'both_within_delta_e76': {str(limit): sum(all(max(value) <= limit for value in case) for case in distances)
                                 for limit in THRESHOLDS},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('revision', nargs='?', default='HEAD', help='Git revision with the reference colors')
    args = parser.parse_args()
    revision = git('rev-parse', '--verify', args.revision).strip()
    changes = git('log', '--first-parent', '--reverse', '--format=%H', revision, '--', CATALOGUE).splitlines()
    cases, excluded = evaluate(route_history(changes), dict(catalogue_at(revision)))
    related = [rows for rows in cases.values() if all(row['last_estimate_source_relation'].startswith('same_') for row in rows)]
    separate = [rows for rows in cases.values() if all(row['last_estimate_source_relation'] == 'different_source_urls' for row in rows)]
    later_estimates = [rows for rows in cases.values() if all(row['last_estimate']['commit'] != changes[0] for row in rows)]
    report = {
        'reference_commit': revision, 'initial_catalogue_commit': changes[0], 'catalogue_revisions': len(changes),
        'compared_route_records': sum(map(len, cases.values())), 'excluded_route_records_by_reason': dict(excluded),
        'first_estimates': scores(cases.values(), 'first_estimate'), 'last_estimates': scores(cases.values(), 'last_estimate'),
        'last_estimates_created_after_initial_catalogue': scores(later_estimates, 'last_estimate'),
        'last_estimates_with_same_source': scores(related, 'last_estimate'),
        'last_estimates_with_different_documented_urls': scores(separate, 'last_estimate'),
        'last_estimates_outside_the_two_source_comparison_groups': len(cases) - len(related) - len(separate),
        'cases': [{'timetable_year': y, 'agency': a, 'mode_group': m, 'line': line, 'official_colors': colors, 'routes': rows}
                  for (y, a, m, line, colors), rows in cases.items()],
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
