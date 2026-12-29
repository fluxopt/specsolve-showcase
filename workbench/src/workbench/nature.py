"""What kind of number an entry is, read off the spec's own maths, so that it is put together as it should be.

Output adds up over technologies, and a price does not. A spec says which is
which without a word of its own for it: what the model multiplies by a variable
is a rate, and what an equation hands on from one step to the next is a stock.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import dataclass, fields, is_dataclass
from functools import lru_cache
from typing import Any, Literal

import mathspec
import yaml
from mathspec import program
from mathspec.spec import Spec

from workbench.project import PARSING


@dataclass(frozen=True)
class Usual:
    """How an entry is put together over a dimension where nobody says otherwise, and why that is."""

    how: Literal['sum', 'mean']
    why: str = ''


@dataclass(frozen=True)
class Nature:
    """What the maths of one spec says of its entries, each known by its table, as ``primal.p``.

    Attributes:
        rates: Why an entry is no amount but so much of one per unit of another.
        stocks: The dimensions along which an entry is handed on, and not made anew.
        terms: The parameters that stand in a sum with a variable, so they add up as it does.
        uses: The parameters that the maths of an entry names.
        filled: What the model takes where the data of a parameter has no row.
        sparse: The entries that may have no row at a coordinate.
    """

    rates: Mapping[str, str]
    stocks: Mapping[str, frozenset[str]]
    terms: frozenset[str]
    uses: Mapping[str, frozenset[str]]
    filled: Mapping[str, float]
    sparse: frozenset[str]

    def usual(self, table: str, dim: str, handed: Mapping[str, str] | None = None) -> Usual | None:
        """How *table* is put together over *dim*, or ``None`` where the maths does not say.

        Args:
            table: An entry, as ``primal.p``.
            dim: One of its dimensions.
            handed: The entries that a sweep hands on from slice to slice, with the dimension it does so along.
        """
        if dim == 'scenario':
            return None
        if dim in self.stocks.get(table, ()) or (handed or {}).get(table) == dim:
            return Usual('mean', f'a stock along {dim}')
        if table in self.rates:
            return Usual('mean', self.rates[table])
        if table.startswith('source.') and table not in self.terms:
            return None
        return Usual('sum')


def handed(sweep: Mapping[str, Any] | None) -> dict[str, str]:
    """The variables that *sweep*, as project.yaml has it, hands on from slice to slice, with its dimension."""
    return {f'primal.{by}': sweep['dim'] for by in _carried(sweep).values()}


def started(sweep: Mapping[str, Any] | None) -> dict[str, str]:
    """The parameters whose data only the first slice of *sweep* has, each with the variable the others take it from."""
    return {f'source.{name}': by for name, by in _carried(sweep).items()}


def _carried(sweep: Mapping[str, Any] | None) -> Mapping[str, str]:
    return (sweep or {}).get('carry') or {}


@lru_cache(maxsize=64)
def written(text: str) -> Nature:
    """The nature of the spec that *text* is, as an archive keeps one beside its answer."""
    with PARSING:
        return of(mathspec.to_spec(yaml.safe_load(text)))


def of(spec: Spec) -> Nature:
    """What the maths of *spec* says of its entries."""
    built = spec.program
    sides = {f'dual.{name}': (one.lhs, one.rhs) for name, one in built.constraints.items()}
    bodies = {f'expression.{name}': one.expression for name, one in built.expressions.items()}
    bounds = [bound for one in built.variables.values() for bound in (one.lower, one.upper) if bound is not None]
    maths = [*(side for both in sides.values() for side in both), *bodies.values(), *bounds]
    maths += [built.objective.expression] if built.objective else []

    terms = {f'source.{name}' for one in maths for name in _terms(one, program.ParameterReference)}
    rates = {f'source.{name}': 'a rate, which the model multiplies' for one in maths for name in _factors(one)}
    divisors = {f'source.{name}' for one in maths for name in _divisors(one)} - terms
    rates |= dict.fromkeys(divisors, 'a rate, which the model divides by')
    rates |= dict.fromkeys(sides, 'a price')
    rates |= {table: 'a ratio' for table, body in bodies.items() if _is_ratio(body)}
    stocks = _stocks(built.constraints.values())
    for table, body in bodies.items():
        along = {dim for one in _terms(body, program.VariableReference) for dim in stocks.get(f'primal.{one}', ())}
        if along:
            stocks[table] = along

    numbers = {name: one.missing for name, one in spec.parameters.items() if type(one.missing) in (int, float)}
    return Nature(
        rates=rates,
        stocks={table: frozenset(along) for table, along in stocks.items()},
        terms=frozenset(terms - rates.keys()),
        uses={table: _named(found) for table, found in {**sides, **bodies}.items()},
        filled={f'source.{name}': float(missing) for name, missing in numbers.items()},
        sparse=frozenset(_sparse(spec)),
    )


def _sparse(spec: Spec) -> Iterator[str]:
    built = spec.program
    for name, one in spec.parameters.items():
        if one.missing == 'absent':
            yield f'source.{name}'
    for schema, group in (('primal', built.variables), ('dual', built.constraints)):
        yield from (f'{schema}.{name}' for name, one in group.items() if one.where is not None)
    yield from (f'expression.{name}' for name in built.expressions)


def _nodes(node: Any) -> Iterator[Any]:
    """Every node of an expression, *node* first."""
    if is_dataclass(node):
        yield node
        for one in fields(node):
            yield from _nodes(getattr(node, one.name))
    elif isinstance(node, tuple | list):
        for one in node:
            yield from _nodes(one)


def _names(node: Any, kind: type) -> set[str]:
    return {one.name for one in _nodes(node) if isinstance(one, kind)}


def _named(node: Any) -> frozenset[str]:
    return frozenset(_names(node, program.ParameterReference))


def _factors(node: Any) -> Iterator[str]:
    """Every parameter that *node* multiplies by a variable."""
    for one in _nodes(node):
        if isinstance(one, program.Multiply):
            for factor, other in ((one.left, one.right), (one.right, one.left)):
                if _names(other, program.VariableReference) and not _names(factor, program.VariableReference):
                    yield from _named(factor)


def _divisors(node: Any) -> Iterator[str]:
    """Every parameter that *node* divides by, an amount such as a load among them."""
    for one in _nodes(node):
        if isinstance(one, program.Divide):
            yield from _named(one.divisor)


def _terms(node: Any, kind: type) -> set[str]:
    """The names of *kind* that *node* adds up, a variable times a number being one of them."""
    if isinstance(node, kind):
        return {node.name}
    if isinstance(node, program.Divide):
        return _terms(node.numerator, kind) if kind is program.VariableReference else set()
    if isinstance(node, program.Multiply) and kind is program.ParameterReference:
        return set()
    if isinstance(node, program.Translate) and kind is program.VariableReference:
        return set()
    if is_dataclass(node):
        return {name for one in fields(node) for name in _terms(getattr(node, one.name), kind)}
    if isinstance(node, tuple | list):
        return {name for one in node for name in _terms(one, kind)}
    return set()


def _is_ratio(body: Any) -> bool:
    """Whether a named expression is a price or a share: what it is made of is divided, or is the price of a rule."""
    while isinstance(body, program.Negate | program.ExpressionReference):
        body = body.operand if isinstance(body, program.Negate) else body.body
    if isinstance(body, program.Multiply):
        return _is_ratio(body.left) or _is_ratio(body.right)
    return isinstance(body, program.Divide | program.Dual)


def _stocks(constraints: Any) -> dict[str, set[str]]:
    """The dimensions along which an equation has a variable twice, once as another step left it."""
    found: dict[str, set[str]] = {}
    for rule in constraints:
        if rule.sense != '==':
            continue
        here = _terms((rule.lhs, rule.rhs), program.VariableReference)
        for one in _nodes((rule.lhs, rule.rhs)):
            if isinstance(one, program.Translate):
                for name in _names(one.operand, program.VariableReference) & here:
                    found.setdefault(f'primal.{name}', set()).add(one.along)
    return found
