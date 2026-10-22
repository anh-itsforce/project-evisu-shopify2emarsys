"""Local-only project guard baseline against the actual SAM source template."""
import json
from pathlib import Path
import guardpycfn

root = Path(__file__).resolve().parents[1]
result = guardpycfn.validate_with_guard(
    (root / 'template.yaml').read_text(),
    (root / 'rules/project.guard').read_text(),
    verbose=True,
)
if isinstance(result, str):
    result = json.loads(result)
report = root / '.local' / 'compliance.json'
report.parent.mkdir(exist_ok=True)
report.write_text(json.dumps(result, indent=2) + '\n')
status = result.get('result', {}).get('container', {}).get('FileCheck', {}).get('status')
rules = [child['container']['RuleCheck'] for child in result.get('result', {}).get('children', []) if 'RuleCheck' in child.get('container', {})]
print(json.dumps({'status': status, 'rules': rules}, indent=2))
raise SystemExit(0 if result.get('success') and status == 'PASS' else 1)
