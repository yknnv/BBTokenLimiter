#!/usr/bin/env python3
"""Combine trusted local counter summaries. Never copies chats or credentials."""
import argparse
import json
import math
import os
from pathlib import Path
import tempfile


def sanitize(summary):
    for key, limit in [('instanceId', 100), ('keyLabel', 60), ('accountGroup', 80)]:
        if not isinstance(summary.get(key), str) or len(summary[key]) > limit:
            raise ValueError('invalid label')
    stamp = summary.get('updatedAt')
    if isinstance(stamp, bool) or not isinstance(stamp, (int, float)) or not math.isfinite(stamp):
        raise ValueError('invalid timestamp')
    daily = {}
    for key in ('calls', 'input', 'write', 'read', 'output'):
        value = summary.get('daily', {}).get(key)
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 10**12:
            raise ValueError('invalid counter')
        daily[key] = value
    quota = summary.get('quota', {})
    windows = []
    for w in quota.get('windows', [])[:20]:
        if not isinstance(w, dict):
            continue
        percent = w.get('percent')
        if isinstance(percent, bool) or not isinstance(percent, (int, float)) or not math.isfinite(percent) or not 0 <= percent <= 100:
            continue
        name = w.get('name')
        if not isinstance(name, str):
            continue
        windows.append({'name': name[:80], 'percent': percent, 'resetsAt': w.get('resetsAt') if isinstance(w.get('resetsAt'), str) and len(w['resetsAt']) < 80 else None})
    checked = quota.get('checkedAt', 0)
    if not isinstance(checked, (int, float)) or not math.isfinite(checked):
        checked = 0
    return {key: summary[key] for key in ('instanceId', 'keyLabel', 'accountGroup', 'updatedAt')} | {'daily': daily, 'quota': {'checkedAt': checked, 'windows': windows}}



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('sources', type=Path, nargs='+')
    args = parser.parse_args()
    items, seen = [], set()
    for source in args.sources:
        try:
            if source.stat().st_size > 65536:
                raise ValueError('oversize source')
            item = sanitize(json.loads(source.read_text()))
            if item['instanceId'] not in seen:
                items.append(item)
                seen.add(item['instanceId'])
        except (OSError, ValueError, TypeError, AttributeError):
            parser.exit(2, 'A source summary is unavailable or invalid. The previous aggregate was kept.\n')
    if len(items) > 100:
        parser.exit(2, 'Too many sources.\n')
    descriptor, temporary = tempfile.mkstemp(prefix='.token-limiter-', dir=args.output.parent)
    try:
        with os.fdopen(descriptor, 'w') as stream:
            json.dump(items, stream)
        os.replace(temporary, args.output)
    finally:
        Path(temporary).unlink(missing_ok=True)


if __name__ == '__main__':
    main()
