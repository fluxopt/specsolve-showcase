# A copy of the project for `model.spec.ts` alone, because a change of the model is a change of every scenario.
set -e
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
cp -r projects/pathway "$work/pathway"
rm -rf "$work/pathway/runs"
git -C "$work/pathway" init -q -b main
git -C "$work/pathway" add .
git -C "$work/pathway" -c user.name=test -c user.email=test@example.com commit -q -m "the project"
uv run workbench run --project "$work/pathway" --runs "$work/runs" base
exec uv run workbench serve --project "$work/pathway" --runs "$work/runs" --port 8767
