# chess.com accuracy benchmark

- Source: 10 chess.com blitz games between strong players, April 2026
- Our depth: 16, Stockfish, MultiPV=3 (container default threads/hash)
- Run completed in 6.5 min

## Summary

| metric | value |
|---|---|
| games | 10 |
| data points (sides × games) | 20 |
| **MAE vs chess.com** | **5.32** |
| mean signed bias (ours − ref) | -0.29 |
| max absolute delta | 21.47 |
| within ±3 pts | 45% |
| within ±5 pts | 70% |

The games and the per-game table are not in the repository: we don't publish chess.com's games without their permission (#208).
