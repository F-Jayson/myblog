export type GameDirection = "up" | "down" | "left" | "right";

export type Point = { x: number; y: number };

export type SnakeState = {
	width: number;
	height: number;
	snake: Point[];
	direction: GameDirection;
	queued: GameDirection;
	food: Point;
	score: number;
	alive: boolean;
	won: boolean;
};

const opposite: Record<GameDirection, GameDirection> = { up: "down", down: "up", left: "right", right: "left" };

function samePoint(left: Point, right: Point) {
	return left.x === right.x && left.y === right.y;
}

function stepPoint(point: Point, direction: GameDirection): Point {
	if (direction === "up") return { x: point.x, y: point.y - 1 };
	if (direction === "down") return { x: point.x, y: point.y + 1 };
	if (direction === "left") return { x: point.x - 1, y: point.y };
	return { x: point.x + 1, y: point.y };
}

function randomEmpty(width: number, height: number, occupied: Point[], random: () => number) {
	const open: Point[] = [];
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			if (!occupied.some((point) => point.x === x && point.y === y)) open.push({ x, y });
		}
	}
	if (!open.length) return null;
	return open[Math.floor(random() * open.length)] ?? open[0];
}

export function createSnake(width = 16, height = 16, random: () => number = Math.random): SnakeState {
	const y = Math.floor(height / 2);
	const snake = [{ x: 4, y }, { x: 3, y }, { x: 2, y }];
	const food = randomEmpty(width, height, snake, random) ?? { x: width - 1, y };
	return { width, height, snake, direction: "right", queued: "right", food, score: 0, alive: true, won: false };
}

export function queueSnakeDirection(state: SnakeState, direction: GameDirection): SnakeState {
	// [243] 同向直接返回原对象，避免无意义的状态更新与重渲染
	if (!state.alive || direction === state.queued) return state;
	// [243] 只和 queued 比较无法防止同一 tick 内两次转向形成掉头：
	// 实际移动方向 state.direction 也必须一起判断。
	if (opposite[state.queued] === direction || opposite[state.direction] === direction) return state;
	return { ...state, queued: direction };
}

export function stepSnake(state: SnakeState, random: () => number = Math.random): SnakeState {
	if (!state.alive) return state;
	const direction = state.queued;
	const head = stepPoint(state.snake[0], direction);
	if (head.x < 0 || head.y < 0 || head.x >= state.width || head.y >= state.height) {
		return { ...state, direction, alive: false };
	}
	const eating = samePoint(head, state.food);
	const body = eating ? state.snake : state.snake.slice(0, -1);
	if (body.some((point) => samePoint(point, head))) return { ...state, direction, alive: false };
	const snake = [head, ...state.snake];
	if (!eating) snake.pop();
	if (!eating) return { ...state, snake, direction, queued: direction, alive: true };
	const score = state.score + 10;
	if (snake.length >= state.width * state.height) {
		return { ...state, snake, direction, queued: direction, score, alive: false, won: true };
	}
	const food = randomEmpty(state.width, state.height, snake, random) ?? state.food;
	return { ...state, snake, direction, queued: direction, food, score, alive: true };
}

export type Board = number[][];
export type Combine = (left: number, right: number) => number | null;

const BOARD_SIZE = 4;

function emptyBoard(): Board {
	return Array.from({ length: BOARD_SIZE }, () => Array.from({ length: BOARD_SIZE }, () => 0));
}

function transpose(board: Board): Board {
	return board[0].map((_, column) => board.map((row) => row[column] ?? 0));
}

function slideLine(line: number[], combine: Combine) {
	const tiles = line.filter((value) => value !== 0);
	const next: number[] = [];
	let gained = 0;
	for (let index = 0; index < tiles.length; index += 1) {
		const current = tiles[index] ?? 0;
		const following = tiles[index + 1];
		const merged = following === undefined ? null : combine(current, following);
		// [244] Combine 的返回类型是 number | null，真值判断会把合法的 0 当成「不合并」
		if (merged !== null) {
			next.push(merged);
			gained += merged;
			index += 1;
		} else {
			next.push(current);
		}
	}
	while (next.length < line.length) next.push(0);
	return { line: next, gained, moved: next.some((value, index) => value !== line[index]) };
}

function slideLeft(board: Board, combine: Combine) {
	let gained = 0;
	let moved = false;
	const next = board.map((row) => {
		const slid = slideLine(row, combine);
		gained += slid.gained;
		moved = moved || slid.moved;
		return slid.line;
	});
	return { board: next, gained, moved };
}

export function slideBoard(board: Board, direction: GameDirection, combine: Combine) {
	if (direction === "left") return slideLeft(board, combine);
	if (direction === "right") {
		const slid = slideLeft(board.map((row) => [...row].reverse()), combine);
		return { board: slid.board.map((row) => [...row].reverse()), gained: slid.gained, moved: slid.moved };
	}
	if (direction === "up") {
		const slid = slideLeft(transpose(board), combine);
		return { board: transpose(slid.board), gained: slid.gained, moved: slid.moved };
	}
	const turned = transpose(board).map((row) => [...row].reverse());
	const slid = slideLeft(turned, combine);
	return { board: transpose(slid.board.map((row) => [...row].reverse())), gained: slid.gained, moved: slid.moved };
}

function emptyCells(board: Board) {
	const cells: Point[] = [];
	board.forEach((row, y) => row.forEach((value, x) => { if (value === 0) cells.push({ x, y }); }));
	return cells;
}

export function spawnTile(board: Board, value: number, random: () => number = Math.random) {
	const cells = emptyCells(board);
	if (!cells.length || value <= 0) return board;
	const spot = cells[Math.floor(random() * cells.length)] ?? cells[0];
	return board.map((row, y) => row.map((cell, x) => (x === spot.x && y === spot.y ? value : cell)));
}

export function hasMoves(board: Board, combine: Combine) {
	if (board.some((row) => row.some((cell) => cell === 0))) return true;
	for (let y = 0; y < board.length; y += 1) {
		for (let x = 0; x < board[y].length; x += 1) {
			const value = board[y][x] ?? 0;
			if (x + 1 < board[y].length && combine(value, board[y][x + 1] ?? 0) !== null) return true;
			if (y + 1 < board.length && combine(value, board[y + 1]?.[x] ?? 0) !== null) return true;
		}
	}
	return false;
}

export function createBoard(spawnValue: (random: () => number) => number, random: () => number = Math.random) {
	let board = emptyBoard();
	board = spawnTile(board, spawnValue(random), random);
	board = spawnTile(board, spawnValue(random), random);
	return board;
}

export type NumberTile = {
	id: number;
	value: number;
	row: number;
	col: number;
	fresh: boolean;
	pop: boolean;
	ghost: boolean;
};

let tileSerial = 1;

function nextTileId() {
	tileSerial += 1;
	return tileSerial;
}

export function createTiles(spawnValue: (random: () => number) => number, random: () => number = Math.random): NumberTile[] {
	const board = createBoard(spawnValue, random);
	const tiles: NumberTile[] = [];
	board.forEach((row, y) => row.forEach((value, x) => {
		if (value) tiles.push({ id: nextTileId(), value, row: y, col: x, fresh: true, pop: false, ghost: false });
	}));
	return tiles;
}

function axisOf(direction: GameDirection, row: number, col: number, size: number) {
	if (direction === "left") return { line: row, pos: col };
	if (direction === "right") return { line: row, pos: size - 1 - col };
	if (direction === "up") return { line: col, pos: row };
	return { line: col, pos: size - 1 - row };
}

function placeOnAxis(direction: GameDirection, line: number, pos: number, size: number) {
	if (direction === "left") return { row: line, col: pos };
	if (direction === "right") return { row: line, col: size - 1 - pos };
	if (direction === "up") return { row: pos, col: line };
	return { row: size - 1 - pos, col: line };
}

export function moveTiles(tiles: NumberTile[], direction: GameDirection, combine: Combine, spawnValue: (random: () => number) => number, random: () => number = Math.random) {
	const size = BOARD_SIZE;
	const active = tiles.filter((tile) => !tile.ghost);
	const lines: Array<Array<NumberTile & { line: number; pos: number }>> = Array.from({ length: size }, () => []);
	for (const tile of active) {
		const axis = axisOf(direction, tile.row, tile.col, size);
		lines[axis.line]?.push({ ...tile, line: axis.line, pos: axis.pos, fresh: false, pop: false, ghost: false });
	}
	const next: NumberTile[] = [];
	let gained = 0;
	let moved = false;
	for (const lineTiles of lines) {
		lineTiles.sort((left, right) => left.pos - right.pos);
		let pos = 0;
		for (let index = 0; index < lineTiles.length; index += 1) {
			const current = lineTiles[index];
			if (!current) continue;
			const following = lineTiles[index + 1];
			const merged = following ? combine(current.value, following.value) : null;
			// [244] 同上：0 是合法合并结果，必须显式判断 null
			if (following && merged !== null) {
				const spot = placeOnAxis(direction, current.line, pos, size);
				if (current.row !== spot.row || current.col !== spot.col || following.row !== spot.row || following.col !== spot.col) moved = true;
				next.push({ ...current, ...spot, value: merged, pop: true, fresh: false, ghost: false });
				next.push({ ...following, ...spot, fresh: false, pop: false, ghost: true });
				gained += merged;
				index += 1;
			} else {
				const spot = placeOnAxis(direction, current.line, pos, size);
				if (current.row !== spot.row || current.col !== spot.col) moved = true;
				next.push({ ...current, ...spot, fresh: false, pop: false, ghost: false });
			}
			pos += 1;
		}
	}
	if (!moved) return { tiles: active.map((tile) => ({ ...tile, fresh: false, pop: false, ghost: false })), scoreGained: 0, moved: false };
	const occupied = new Set(next.filter((tile) => !tile.ghost).map((tile) => `${tile.row},${tile.col}`));
	const empty: Point[] = [];
	for (let row = 0; row < size; row += 1) {
		for (let col = 0; col < size; col += 1) {
			if (!occupied.has(`${row},${col}`)) empty.push({ x: col, y: row });
		}
	}
	if (empty.length) {
		const spot = empty[Math.floor(random() * empty.length)] ?? empty[0];
		next.push({ id: nextTileId(), value: spawnValue(random), row: spot.y, col: spot.x, fresh: true, pop: false, ghost: false });
	}
	return { tiles: next, scoreGained: gained, moved: true };
}

export function tilesHaveMoves(tiles: NumberTile[], combine: Combine) {
	const board = emptyBoard();
	for (const tile of tiles) {
		if (tile.ghost) continue;
		const row = board[tile.row];
		if (row) row[tile.col] = tile.value;
	}
	return hasMoves(board, combine);
}

export function classicSpawn(random: () => number) {
	return random() < 0.9 ? 2 : 4;
}

export function classicCombine(left: number, right: number) {
	return left > 0 && left === right ? left + right : null;
}

const fibonacciValues = [1, 2, 3, 5, 8, 13];

function fibonacciIndex(value: number) {
	if (!Number.isInteger(value) || value < 1) return -1;
	while ((fibonacciValues[fibonacciValues.length - 1] ?? 0) < value && fibonacciValues.length < 80) {
		const last = fibonacciValues[fibonacciValues.length - 1] ?? 0;
		const previous = fibonacciValues[fibonacciValues.length - 2] ?? 0;
		const next = last + previous;
		if (!Number.isSafeInteger(next)) break;
		fibonacciValues.push(next);
	}
	return fibonacciValues.indexOf(value);
}

export function fibonacciSpawn(random: () => number) {
	return random() < 0.9 ? 1 : 2;
}

// Two 1s become 2. Other tiles merge only with a neighboring Fibonacci number,
// so 2 does not merge with 2, while 1+2=3 and 2+3=5.
export function fibonacciCombine(left: number, right: number) {
	if (left === 1 && right === 1) return 2;
	const leftIndex = fibonacciIndex(left);
	const rightIndex = fibonacciIndex(right);
	if (leftIndex >= 0 && rightIndex >= 0 && Math.abs(leftIndex - rightIndex) === 1) return left + right;
	return null;
}

export type SnakeDifficulty = "easy" | "normal" | "hard";

export const SNAKE_PRESETS: Record<SnakeDifficulty, { width: number; height: number; intervalMs: number; label: string }> = {
	easy: { width: 12, height: 12, intervalMs: 180, label: "简单" },
	normal: { width: 16, height: 16, intervalMs: 140, label: "普通" },
	hard: { width: 22, height: 22, intervalMs: 90, label: "困难" },
};

export type MineDifficulty = "beginner" | "intermediate" | "expert";

export type MineSetup = { rows: number; cols: number; mines: number; label: string };

export const MINE_PRESETS: Record<MineDifficulty, MineSetup> = {
	beginner: { rows: 9, cols: 9, mines: 10, label: "初级" },
	intermediate: { rows: 16, cols: 16, mines: 40, label: "中级" },
	expert: { rows: 16, cols: 30, mines: 99, label: "高级" },
};

export function customMineSetup(rows: number, cols: number, mines: number): { setup: MineSetup } | { error: string } {
	const nextRows = Math.floor(rows);
	const nextCols = Math.floor(cols);
	const nextMines = Math.floor(mines);
	if (!Number.isInteger(nextRows) || nextRows < 5 || nextRows > 30) return { error: "行数需要在 5 到 30 之间" };
	if (!Number.isInteger(nextCols) || nextCols < 5 || nextCols > 40) return { error: "列数需要在 5 到 40 之间" };
	const maxMines = nextRows * nextCols - 1;
	if (!Number.isInteger(nextMines) || nextMines < 1 || nextMines > maxMines) return { error: `雷数需要在 1 到 ${maxMines} 之间` };
	return { setup: { rows: nextRows, cols: nextCols, mines: nextMines, label: "自定义" } };
}

export type MineCell = { mine: boolean; open: boolean; flag: boolean; question: boolean; near: number };

export type MineState = {
	rows: number;
	cols: number;
	mines: number;
	cells: MineCell[];
	alive: boolean;
	won: boolean;
	started: boolean;
};

function mineNeighbors(index: number, cols: number, rows: number) {
	const x = index % cols;
	const y = Math.floor(index / cols);
	const found: number[] = [];
	for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
		for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
			if (!offsetX && !offsetY) continue;
			const nextX = x + offsetX;
			const nextY = y + offsetY;
			if (nextX < 0 || nextY < 0 || nextX >= cols || nextY >= rows) continue;
			found.push(nextY * cols + nextX);
		}
	}
	return found;
}

function placeMines(state: MineState, safeIndex: number, random: () => number) {
	const total = state.rows * state.cols;
	let banned = new Set([safeIndex, ...mineNeighbors(safeIndex, state.cols, state.rows)]);
	if (total - banned.size < state.mines) banned = new Set([safeIndex]);
	const candidates = Array.from({ length: total }, (_, index) => index).filter((index) => !banned.has(index));
	const cells = state.cells.map((cell) => ({ ...cell }));
	for (let index = 0; index < state.mines && index < candidates.length; index += 1) {
		const swap = index + Math.floor(random() * (candidates.length - index));
		const chosen = candidates[swap] ?? candidates[index];
		candidates[swap] = candidates[index] ?? chosen;
		candidates[index] = chosen;
		const cell = cells[chosen];
		if (cell) cell.mine = true;
	}
	cells.forEach((cell, index) => {
		if (cell.mine) return;
		cell.near = mineNeighbors(index, state.cols, state.rows).reduce((totalMines, neighbor) => totalMines + (cells[neighbor]?.mine ? 1 : 0), 0);
	});
	return cells;
}

function floodOpen(cells: MineCell[], index: number, cols: number, rows: number) {
	const stack = [index];
	while (stack.length) {
		const current = stack.pop();
		if (current === undefined) continue;
		const cell = cells[current];
		if (!cell || cell.open || cell.flag || cell.mine) continue;
		cell.open = true;
		cell.question = false;
		if (cell.near !== 0) continue;
		stack.push(...mineNeighbors(current, cols, rows));
	}
}

export function createMineField(setup: MineSetup): MineState {
	return {
		rows: setup.rows,
		cols: setup.cols,
		mines: setup.mines,
		cells: Array.from({ length: setup.rows * setup.cols }, () => ({ mine: false, open: false, flag: false, question: false, near: 0 })),
		alive: true,
		won: false,
		started: false,
	};
}

export function createMines(difficulty: MineDifficulty): MineState {
	return createMineField(MINE_PRESETS[difficulty]);
}

function settled(state: MineState, cells: MineCell[]): MineState {
	const won = state.alive && cells.every((cell) => cell.mine || cell.open);
	const revealed = won ? cells.map((cell) => ({ ...cell, open: cell.mine ? cell.open : true })) : cells;
	return { ...state, cells: revealed, won, started: true };
}

export function openMine(state: MineState, index: number, random: () => number = Math.random): MineState {
	if (!state.alive || state.won || index < 0 || index >= state.cells.length) return state;
	const target = state.cells[index];
	if (!target || target.open || target.flag) return state;
	const cells = state.started ? state.cells.map((cell) => ({ ...cell })) : placeMines(state, index, random);
	const cell = cells[index];
	if (!cell) return state;
	if (cell.mine) {
		return { ...state, started: true, alive: false, cells: cells.map((item) => ({ ...item, open: item.mine ? true : item.open })) };
	}
	floodOpen(cells, index, state.cols, state.rows);
	return settled({ ...state, alive: true }, cells);
}

export function cycleMineMark(state: MineState, index: number): MineState {
	if (!state.alive || state.won || index < 0 || index >= state.cells.length) return state;
	const cells = state.cells.map((cell, cellIndex) => {
		if (cellIndex !== index || cell.open) return cell;
		if (cell.flag) return { ...cell, flag: false, question: true };
		if (cell.question) return { ...cell, flag: false, question: false };
		return { ...cell, flag: true, question: false };
	});
	return { ...state, cells };
}

export function mineFlagCount(state: MineState) {
	return state.cells.reduce((total, cell) => total + (cell.flag ? 1 : 0), 0);
}
