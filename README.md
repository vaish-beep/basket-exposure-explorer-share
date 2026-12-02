# Basket Exposure Explorer

Explore shared exposures, compare dated portfolios, replay news and model losses for up to 20 stocks plus USD cash. The app runs on your own computer and connects to Reflexivity’s Knowledge Graph and Calculator through OAuth. Live features use the data services available to your Reflexivity account.

## Run

Install Node.js 22 or newer, then run these commands from your local copy of this repository.

```sh
npm ci
npm start
```

Open [Basket Exposure Explorer](http://127.0.0.1:4317/). Choose **Connect to Reflexivity**, complete sign-in, and select **Analyze positions**. Keep the terminal open while using the app. Press Ctrl+C in that terminal to stop it.

## Edit positions

New baskets default to **Dollar amounts (USD)**. Enter each holding’s current market value and the cash balance. For example, $60,000 in AAPL, $30,000 in NVDA and $10,000 cash give 60%, 30% and 10% allocations. Market beta, exposures, tail losses and event impact use the whole basket value. **Equal weight** distributes the equity sleeve evenly and preserves cash.

**Number of shares** values every position at the latest common market-panel date in USD. If any closing price is missing, load market data or choose dollar entry. **Relative weights** allocates the equity sleeve proportionally and accepts cash as a percentage of total capital. To convert an old weight-only draft into dollars, enter its basket value before changing units. The $100,000 conversion value is editable.

**Paste a basket** accepts tickers and sizes in the selected unit, such as `AAPL:60000, NVDA:40000`. An optional exchange identifies a listing, for example `AAPL@NASD`. **Analyze positions** refreshes graph membership. Changing dollar amounts reprices the displayed weights immediately. **Load market data** resolves the listings, then requests USD prices, total-return indexes, share volumes, shares outstanding and market capitalizations from Reflexivity Calculator.

The local download includes dated Knowledge Graph and Calculator examples. The optional files `sample.json` and `market-sample.json` stay outside Git. A fresh clone can load the same types of data after signing in.

## Overlap and dated baskets

The holdings grid counts the entire position value under every returned exposure. The category pie splits each holding among its matches. Choose a grid cell for its evidence and a preview of moving part of that position to cash. **Products** includes reported sales and weighted sales shares for available filing categories. The China detail includes the issuer, geographic definition and reporting period of each sourced revenue measure.

**Save / compare** writes an immutable, named version to this browser’s IndexedDB. Each version contains the entered units, cash, valuation date, available closes, risk sample dates, observed graph membership and evidence captured at save time. Compare a saved version against the editor or another version. The change calculation reprices the original positions, applies allocation edits and cash flows, and finally updates the graph. Missing coverage is identified separately. Without both prices, the comparison reports the combined allocation and price change. Prices use the dates shown on each version.

**Explain this change** selects sentences built from the reconciled numbers and shows the underlying holdings and relationship evidence. On compatible Macs with the Swift toolchain, the server tries Apple’s on-device language model, then local Apple word embeddings for extractive sentence ranking. Other environments display the calculated explanation. The displayed engine identifies which path ran. The snapshots and explanation data stay on the computer.

## Portfolio risk and simulation

**Basket vs S&P 500** compares the entered basket with the S&P 500 USD price index (`spx.price`) from Reflexivity Calculator. The performance period uses the latest 21, 63, 126, 252 or 504 benchmark sessions. Both price paths start at $100 and use the same dates. The basket rebalances daily to the current weights, with a zero return on cash. The return gap is basket price return minus index price return in percentage points. Dollar comparisons use the same starting capital on both sides. Each holding’s contribution to the gap subtracts its starting share of the index gain from its contribution to basket gains. The app shows the index by itself when any holding lacks a complete price history, and explains which prices are missing. This replay of current holdings adds no separate dividends or fees. [S&P 500 index information](https://www.spglobal.com/spdji/en/indices/equity/sp-500/)

The risk view measures Pearson correlations and counts days in which two stocks, or every equity in the basket, fell at least the chosen threshold. Click a pair to see both conditional frequencies and expand the whole-basket count to inspect the dates. The volatility estimate annualizes sample standard deviation by √252. Drawdown uses the largest fall from a running peak in the compounded basket value and requires a continuous history.

Historical VaR uses nearest-rank loss quantiles over overlapping 1-, 5- or 20-session windows. Expected shortfall averages the worst tail fraction, including fractional mass at the boundary. The Monte Carlo draws 4,000 paths using joint moving blocks of up to five consecutive sessions. Every stock receives the same historical dates. The selected seed reproduces the fan chart and tail statistics. Cash earns zero and the portfolio rebalances daily to the entered allocations. At horizons of up to five days simulated outcomes resample the historical windows. Longer horizons combine blocks. Losses are reported in dollars and percent with the sample count, confidence and horizon. Gaps never become multi-day observations. The model cannot generate a new one-day shock beyond its sample.

**Inspect a simulated scenario** shows the actual draws for any numbered path, the path at the selected VaR percentile or the lowest-return path. Each eligible window is equally likely on every draw and can recur. The inspector shows the historical dates in draw order, the window’s frequency across all draws of that length, and each holding’s dollar gain or loss. **Test a custom one-day shock** accepts a percentage price change per holding and totals its dollar impact using the current basket allocation. The custom test runs locally and independently of Monte Carlo or VaR and carries no assigned probability.

The risk table also computes historical and simulated S&P 500 VaR and expected shortfall using the same initial dollars and sampled dates as the selected basket or stock. The dashed line is the simulated index median. The fraction of paths ahead of SPX compares terminal values path by path. The scenario inspector includes the index return on each drawn block and on the complete path. The custom stress test accepts an optional index shock and shows the percentage-point and dollar difference against it.

Raw momentum compounds the USD total-return index over the prior year through 30 calendar days before the scoring date. Daily turnover averages volume divided by shares outstanding over 30 sessions. Market cap measures issuer size. Official Morningstar scores and historical peer percentiles require additional provider data.

## Optimize

Open **Optimize** to propose new weights for the equity sleeve. Cash stays fixed, positions are long-only, and every optimizer shares the same limits: lookback (126, 252 or 504 sessions), maximum weight per stock and an optional one-way turnover limit (the share of the basket bought, which equals the share sold). All three run locally on the market panel already loaded for the basket, with a built-in interior-point solver. **Apply proposed weights to editor** writes the result back in the editor's units.

| Optimizer | What it solves | Main assumption |
| --- | --- | --- |
| **Factor-beta targeting** | The smallest risk-weighted change from today's weights, (w − w₀)ᵀΣ(w − w₀), that brings each chosen factor exposure inside the limits you set | Last year's betas describe the next period |
| **Mean-variance (Markowitz)** | Maximize μᵀw − λ·wᵀΣw. With no return forecast this is the minimum-variance basket | Returns are described by their mean and covariance |
| **Minimum CVaR** | Minimize expected shortfall over the basket's own overlapping 1-, 5- or 20-session historical windows (Rockafellar-Uryasev linear program) | Each historical window is equally likely, and no loss is larger than any in the sample |

**Covariance.** The sample covariance of daily USD price returns is shrunk toward a scaled identity (Ledoit-Wolf), so noisy correlations cannot create fake hedges. The page shows the shrinkage intensity.

**Factor model.** Every holding is regressed once, jointly, on the S&P 500 and each selected factor, so overlapping factors are not double counted. As in **Theme sensitivity**, each factor is first market-adjusted (only the part the S&P 500 does not explain is used), so the market beta is each stock's plain market beta and a factor beta is the response to a factor move beyond the market. An estimated theme from **Theme sensitivity**, and any country or currency series present in the market data, can be selected as factors. Betas are shrunk toward the basket's average in proportion to their standard error (Vasicek / empirical Bayes). The factor covariance is BΣ_FBᵀ plus specific variance. When no allocation meets the limits, the page shows the exposure range the weight cap and turnover limit can reach.

**Return forecasts for mean-variance.** The default uses none. **Your views (Black-Litterman)** starts from the implied return that makes today's weights optimal at the chosen risk aversion, so with no views nothing changes. A view above a holding's implied return adds weight, and a view below it removes weight, in proportion to your confidence (τ = 0.05). **Historical, shrunk** moves each one-year mean toward the basket average (James-Stein). Past returns are a weak forecast. The frontier traces the best basket for each risk aversion under the same limits.

Results compare current and proposed annual volatility, market beta, expected shortfall, turnover in dollars and each holding's share of risk. Proposals ignore trading costs beyond the turnover limit and describe the past sample. They are a starting point, not investment advice.

## Event replay

Event replay starts with the tickers in the editor. Choose a dated basket under **Holdings for replay** to search its tickers, or filter announcements to one holding. When connected, the app automatically searches Reflexivity for matching company catalysts and earnings recaps. The optional local market sample includes a dated set of announcements for its covered tickers. You can also enter a timestamped custom event. Opening an event or a worked example uses separate analysis inputs and preserves the editor, cash and exposure grid. Reflexivity publication time can be edited to the first public disclosure. Replay 1, 5, 63, 126 or 252 sessions once the complete horizon exists. The default starts at the first regular U.S. close after publication, with an override for early closes. Equity total returns compound, and prior-day basket value times current weight times daily stock return gives each holding’s linked contribution. The displayed benchmark is SPX price return. Compare with a genuinely pre-event saved version where available; the current editor is a hypothetical starting portfolio.

The peer test takes pairs of exposed and less-exposed listings with a source published before the event supporting industry, region and relative exposure. Current Knowledge Graph competitors are suggestions. Both sides need a pre-event market cap within a factor of three and a 60-session SPX beta difference no greater than 0.35 on at least 48 common returns. The screen uses no post-event observations. The return spread shows the number of qualified controls and covered treated weight. A realized spread alone does not establish causality.

## Theme sensitivity

Open **Theme sensitivity** to connect Knowledge Graph themes to price risk. Pick one of the themes the graph links to your holdings (listed after **Analyze positions**) or type any theme, then choose **Estimate theme betas**.

1. **Graph links.** The app asks the Knowledge Graph (`find_theme_companies`) for the theme's highest-ranked companies and, filtered to your listings, each holding's rank in that theme.
2. **Theme factor.** The top 10, 20 or 30 ranked companies outside your basket form an equal-weight, daily-rebalanced index of USD price returns from Calculator. Holdings are excluded so no stock is regressed on an index that contains it. A company needs 80% of the last 252 sessions, and each day needs at least three companies or half of those used.
3. **Theme beta.** Each holding's daily price return is regressed on an intercept, the S&P 500 and the part of the theme factor the S&P 500 does not explain, over the same 252 sessions (at least 202 complete days). This is the same estimator as the country and currency betas. The theme beta is the response to a 1% theme move beyond the market. The basket beta is the weighted sum, with cash at zero.

The holdings table puts the graph rank next to the estimated beta, t-statistic and contribution. **Graph vs prices** marks holdings that are linked and move with the theme, linked without a reliable response (|t| < 2), or unlinked but price-sensitive, which is worth checking for exposure the graph does not record. The page also shows the dollar effect of a +10% theme move with the S&P 500 held fixed, theme-linked annualized volatility, partial R² and the factor's own S&P 500 beta. Estimates describe the past year and are not a forecast.

## Factor benchmarks

Open **Benchmark & beta → Factor benchmarks** and choose the fixed equal-weight AAPL, MSFT and NVDA basket, the S&P 500 index or a saved basket. Saved allocations stay frozen at their recorded weights. The **S&P 500 index (SPX)** benchmark is one holding at 100%, measured from the same `spx.price` series as **Basket vs S&P 500**, so it needs no extra listings. Its Market beta is 1.00. Momentum, Volatility, Downside deviation and Short-term reversal use index price levels without dividends. Downside deviation is the index's own diversified figure, while the basket side is a weighted average of stock measures. Size, Liquidity and the analyst target measures have no index value and show no gap. Both baskets use the same scoring date and Calculator inputs. **Load data for both baskets** requests the union of their listings. The included local sample already covers the fixed reference.

Select any of the nine measures. Momentum, Liquidity, Size and Volatility describe prior returns, share turnover, market cap and the range of annual returns. Five additional measures extend the comparison.

| Measure | What the basket comparison shows |
| --- | --- |
| Market beta | Weighted sensitivity to the S&P 500 using the same 252 daily USD price returns for every covered stock. The gap compares the two baskets’ betas to SPX. [Beta methodology](https://rpc.cfainstitute.org/sites/default/files/-/media/documents/code/gips/measures-risk-adjusted-return.pdf) |
| Downside deviation | Weighted stock-level downside risk. For each stock, square negative daily total returns, average over all 252 sessions and annualize the square root by √252. Diversification affects the downside risk of the combined portfolio. [Downside deviation formula](https://github.com/braverock/PerformanceAnalytics/blob/master/R/DownsideDeviation.R) |
| Short-term reversal | Negative of the last 21 trading sessions’ cumulative USD total return. A higher reading means a greater tilt toward recent losers. |
| Analyst target midpoint gap | Midpoint of the high and low I/B/E/S price targets divided by the USD close, minus one. The midpoint uses the two extremes. |
| Analyst target spread | Difference between the high and low I/B/E/S targets divided by the USD close. The range measures disagreement between the extremes. [I/B/E/S broker estimates](https://www.lseg.com/en/data-catalogue/company-data/ibes-estimates/broker-estimates) |

Click a factor to see each holding’s signed contribution, calculated as its portfolio weight minus its benchmark weight, multiplied by the stock measure. Benchmark-only positions appear in the breakdown. Cash contributes zero. Coverage uses total basket value. Partial gaps use the measured contributions and the original weights. Percentage measures show gaps in percentage points. Open **How … is measured** for the calculation and its inputs.

**Load data for both baskets** includes the Calculator fields `ibes_target_price_high` and `ibes_target_price_low`. Both target observations and the USD close must be available on the scoring date. The holding breakdown shows the three input prices. The November 18, 2026 local sample includes target quotes for AAPL. A missing target leaves that holding’s measure blank.

## Portfolio market beta

Open **Market beta**, connect to Reflexivity, then choose **Connect Calculator** if prompted. The app resolves each stock’s listing and reads historical prices for the stocks and the S&P 500 price index (`spx.price`) from Reflexivity Calculator’s `get_snake_data_v3` tool. Research and Calculator use separate, resource-scoped sign-ins. The only inputs sent to these services are listing queries, identifiers and the requested history length. Position weights stay on the computer.

The default lookback is 252 S&P 500 sessions (about one year). You can also use 126 or 504 sessions. The estimator uses simple daily USD price returns and excludes the current New York date. Both prices for each return must be present on consecutive benchmark dates for every holding. All regressions use the same sample. The app shows its actual dates and observation count. It requires at least 80% of the target window, usable USD history for every holding and a varying benchmark. The holdings table identifies gaps and ambiguous listings.

Each stock’s beta is the covariance of its returns with S&P 500 returns divided by the variance of S&P 500 returns. The stock’s allocation times its beta is its contribution. The contributions sum to the basket’s beta at the current weights. For example, a beta of 1.20 implies a market-linked move of approximately −1.20% for a −1% index move. The slider lets you try other moves. Changing weights recalculates immediately. After changing tickers, select **Calculate market beta** to fetch the new price histories. **Refresh prices** reloads the current basket.

The price series has no separate corporate-action adjustment flag. The calculation uses the supplied prices and adds no cash dividends. Interpret the result as historical price sensitivity. [Reflexivity Calculator tool specification](https://github.com/toggleglobal/rflx/blob/main/services/calculator/pkg/mcp/server.go) · [CFA Institute’s definition of beta](https://rpc.cfainstitute.org/-/media/documents/code/gips/measures-risk-adjusted-return.pdf)

## Ticker charts

Open **Ticker charts** and select a stock from **Positions**. **Reflexivity Scenario Insights** uses your existing Reflexivity sign-in. Choose a published scenario to see its median forecast and the available low–high range. The chart expresses projected change relative to the first forecast point. Move across the chart or use **Inspect a date** with the keyboard to read individual points.

**Reflexivity Price History** displays daily closing prices when a Reflexivity API account is configured with access to `GET /price-history/v2/prices`. Set `REFLEXIVITY_PRICE_CLIENT_ID` and `REFLEXIVITY_PRICE_CLIENT_SECRET` securely in the server process environment before starting the app. Use credentials issued for this API by Reflexivity. The app requests access tokens server-side and keeps them in memory. Choose a range from one month to one year. Availability depends on the listing and account entitlement.

## How matching works

Each holding contributes its top three relationships in each graph category. A shared exposure combines the weights of holdings linked to the same graph node within that category. Matched weight uses the full entered basket as the denominator, including cash and unresolved holdings. The holdings list shows resolution and partial coverage. The report orders exposures by matched weight, then holding count and weighted average graph rank. Graph rank 1 is strongest. The ranking reflects graph relationships. A matched percentage measures portfolio weight and does not measure an exposure’s share of revenue, financial sensitivity or expected return.

The five theme and geography categories also show a pie chart. To avoid double-counting, the pie divides each holding’s weight evenly among the relationships returned for that category. The pie combines smaller slices into **Other exposures** and shows uncovered weight as **No graph match**. Select a named slice in the legend to open the evidence. **Products** uses an evidence list instead. Open a product to find any revenue, growth, backlog, or adoption figures in its relationship evidence. Refer to the evidence for the reporting period and scope, since a figure may cover a wider segment.

The app listens on loopback and keeps OAuth tokens in server memory for the browser session. The browser’s session storage keeps position edits when you reload the same tab. Live ticker queries go to Reflexivity. Evidence text is shown as returned by the graph and can use different reporting-period labels from company filings.

## Hypotheses and exposure alerts

Open **Hypotheses & alerts** and enter a target, or try one of the three examples. **Interpret hypothesis** drafts the measure and bounds. The target preview shows the calculation on the positions in the editor. **Activate alert** saves the reviewed rule and starts checking live data. Changing a dollar amount, share count or cash balance in the bound editor triggers a fresh check. To move monitoring to a different browser tab, choose **Use these positions** there.

- **Weighted Momentum** sums each stock’s weight times its natural log total return from approximately one year ago through 30 calendar days before the scoring date. An active Momentum limit subtracts the same measure of the fixed, equal-weight AAPL / MSFT / NVDA reference.
- **Weight in high-momentum stocks** first tests each stock’s simple return over that same period against a user-defined cutoff. It sums the qualifying stock weights using the entire basket, including USD cash, as the denominator. Both limits and cutoffs are inclusive.
- **Country and currency beta** is available here and under **Benchmark & beta**. Eight country ETFs represent China, Japan, Germany, the United Kingdom, Canada, Australia, Taiwan and India. The seven currencies are EUR, JPY, GBP, CHF, CAD, AUD and NZD. All FX histories are quoted as dollars per unit of foreign currency. The factor screen shows its source, sample dates and uncertainty.
- The regression includes an intercept, the daily SPX price return and one factor at a time. Every stock uses the same complete observations from the latest 252 market sessions, with a minimum of 202. Basket beta equals the sum of stock betas times portfolio weights. The conditional shock in dollars equals portfolio value × beta × the fractional factor move. Percentage-only baskets show the percentage effect. Factor-linked volatility is the absolute basket beta times the annualized volatility of the factor residual after removing SPX. Partial R² is the share of remaining market-adjusted return variance explained by the factor. The approximate 95% interval uses ordinary least-squares standard errors. Overlapping factor estimates cannot be added as independent risks.
- Stock and SPX series come from Reflexivity Calculator. Country series are iShares daily USD NAV per share before distributions. FX series are daily Fed H.10 noon observations distributed through FRED. Timing and publication lags can reduce precision. These are local market sensitivities. The reference model uses seven regional exposures and a different multivariate currency methodology. A country ETF beta cannot establish a country’s share of company revenue. [iShares China ETF](https://www.ishares.com/us/products/239619/) · [Fed H.10 via FRED](https://fred.stlouisfed.org/series/DEXUSEU)

The market-data selection controls previews. The bundled dated study can be replayed offline. Active rules always require recent live inputs and record missing or stale data as **Data unavailable**. While the local server runs and has an authorized Research and Calculator session, it refreshes every five minutes, including with the tab closed. Server-sent events deliver changes to open tabs. A browser that supports desktop notifications can opt in from Alert history. The underlying series update at their providers’ close or publication cadence. After a server restart, reopen the same browser profile and reconnect the providers. Rule definitions, monitored holdings and the latest 150 state transitions are saved under the private local `.basket-watch/` directory. The browser’s monitor cookie identifies its rules. OAuth tokens stay in server memory.

### Reflexivity LLM connection

The app follows the existing Reflexivity watchlist assistant’s model-gateway contract. In a managed environment, the server reads the existing `MTC_ENDPOINT` and `MTC_PROJECT_ID`, with optional `MTC_SERVICE`, `MTC_MODEL`, `MTC_DEFAULT_REQUEST_TYPE` and `MTC_BEARER_TOKEN`. Use the authorized project for the Explorer. The request goes to the gateway’s `/v1/chat/completions` with service, project, provider, request and session attribution. An existing server-side `REFLEXIVITY_ALFRED_TOKEN` with the `alfred:AskGeneralKnowledge` grant can alternatively use the public Reflexivity Alfred endpoint. Keep credentials in the server environment.

The model interprets the hypothesis into a constrained rule. On a state change it can select supporting facts from the calculated holding contributions. The calculation controls every threshold, state and alert. The UI identifies the engine used. Without a working model route, the three example sentence patterns and the full structured editor remain available. [Watchlist assistant caller](https://github.com/toggleglobal/watchlist-assistant/blob/main/cmd/watchlist-assistant/wire.go) · [Reflexivity gateway contract](https://github.com/toggleglobal/rflx/tree/main/services/multimodeltrafficcontrol)
