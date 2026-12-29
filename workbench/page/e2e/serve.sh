# A copy of the project in a repository of its own, so that a test can solve, write a file and review the change without
# touching this one. The change to review is there from the start: cheap_solar was solved before its lever moved.
set -e
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
cp -r projects/pathway "$work/pathway"
rm -rf "$work/pathway/runs"
echo "description: demand that no lever can meet
patches: [impossible]" > "$work/pathway/scenarios/impossible.yaml"
echo "constraints:
  no_power:
    dims: []
    expression: sum(p) <= 1" > "$work/pathway/patches/impossible.yaml"
git -C "$work/pathway" init -q -b main
git -C "$work/pathway" add .
git -C "$work/pathway" -c user.name=test -c user.email=test@example.com commit -q -m "the project"
uv run workbench run --project "$work/pathway" --runs "$work/runs" base carbon_cap cheap_solar
sed -i.before 's/solar_cost: 0.6/solar_cost: 0.5/' "$work/pathway/scenarios/cheap_solar.yaml"
rm "$work/pathway/scenarios/cheap_solar.yaml.before"
exec uv run workbench serve --project "$work/pathway" --runs "$work/runs" --port 8765
