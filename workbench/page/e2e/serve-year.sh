# The year model as it is in the repository, 8,760 hours in ten regions, in two scenarios without batteries, which solve fast.
# It has no overview of its own, so that a test can see the one that every project has.
set -e
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
cp -r projects/regions "$work/regions"
rm "$work/regions/scenarios/more_storage.yaml" "$work/regions/dashboards/overview.yaml"
echo "levers: {storage: 0}" > "$work/regions/scenarios/base.yaml"
echo "levers: {storage: 0, gas_price: 90}" > "$work/regions/scenarios/dear_gas.yaml"
uv run workbench run --project "$work/regions" --runs "$work/runs" base &
uv run workbench run --project "$work/regions" --runs "$work/runs" dear_gas
wait $!
exec uv run workbench serve --project "$work/regions" --runs "$work/runs" --port 8766
