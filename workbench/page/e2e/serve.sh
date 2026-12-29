# A copy of the project and its own runs, so that a test can break a file or solve without touching the repository.
set -e
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
cp -r projects/pathway "$work/pathway"
rm -rf "$work/pathway/runs"
echo "description: demand that no lever can meet
levers: {co2_policy: none}
patches: [impossible]" > "$work/pathway/scenarios/impossible.yaml"
echo "constraints:
  no_power:
    dims: []
    expression: sum(p) <= 1" > "$work/pathway/patches/impossible.yaml"
uv run workbench run --project "$work/pathway" --runs "$work/runs" base carbon_cap
exec uv run workbench serve --project "$work/pathway" --runs "$work/runs" --port 8765
