import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  brtDateTime,
  brtDayMonth,
  brtTime,
  candleTradesDelta,
  chartPriceBounds,
  chartPriceTicks,
  formatB3Price,
  type B3Candle,
} from '@/lib/b3MarketData';

const PADDING = { top: 12, right: 10, bottom: 22, left: 54 };
const GAP_PRICE_VOLUME = 6;
const VOLUME_RATIO = 0.18;
const MIN_WIDTH = 260;
const DEFAULT_WIDTH = 640;

const UP_COLOR = 'hsl(var(--success))';
const DOWN_COLOR = 'hsl(var(--destructive))';
const GRID_COLOR = 'hsl(var(--border))';
const MUTED_COLOR = 'hsl(var(--muted-foreground))';
const FOREGROUND_COLOR = 'hsl(var(--foreground))';

type Props = {
  candles: B3Candle[];
  /** Nome do ativo/período usado no texto acessível do gráfico. */
  label: string;
  height?: number;
};

type Layout = {
  width: number;
  height: number;
  plotLeft: number;
  plotRight: number;
  slot: number;
  bodyWidth: number;
  priceTop: number;
  priceBottom: number;
  volumeTop: number;
  volumeBottom: number;
  bounds: { min: number; max: number };
  activity: (number | null)[];
  maxActivity: number;
  xAt: (index: number) => number;
  yPrice: (value: number) => number;
  yActivity: (value: number) => number;
};

/**
 * Gráfico de candles em SVG puro (sem dependência nova) para os candles
 * reais de WIN/WDO gravados pelo bridge do Profit Pro. Somente exibição.
 */
export const B3CandlestickChart = ({ candles, label, height = 288 }: Props) => {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const measured = element.clientWidth;
      if (measured > 0) setWidth(Math.max(MIN_WIDTH, Math.round(measured)));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = candles.length;
  const activeIndex = hover != null && hover >= 0 && hover < count ? hover : null;

  const plotLeft = PADDING.left;
  const plotRight = Math.max(plotLeft + 10, width - PADDING.right);
  const plotWidth = plotRight - plotLeft;
  const plotTop = PADDING.top;
  const plotBottom = height - PADDING.bottom;
  const plotHeight = Math.max(10, plotBottom - plotTop);
  const volumeHeight = Math.max(12, Math.round(plotHeight * VOLUME_RATIO));
  const priceTop = plotTop;
  const volumeBottom = plotBottom;
  const volumeTop = volumeBottom - volumeHeight;
  const priceBottom = volumeTop - GAP_PRICE_VOLUME;

  const bounds = chartPriceBounds(candles, 0.08) ?? { min: 0, max: 1 };
  const ticks = chartPriceTicks(bounds, 5);
  const slot = count > 0 ? plotWidth / count : plotWidth;
  const bodyWidth = Math.max(1, Math.min(14, slot * 0.62));
  const activity = candleTradesDelta(candles);
  const maxActivity = Math.max(1, ...activity.map((value) => (value != null && value > 0 ? value : 0)));

  const layout: Layout = {
    width,
    height,
    plotLeft,
    plotRight,
    slot,
    bodyWidth,
    priceTop,
    priceBottom,
    volumeTop,
    volumeBottom,
    bounds,
    activity,
    maxActivity,
    xAt: (index) => plotLeft + slot * (index + 0.5),
    yPrice: (value) =>
      priceBottom - ((value - bounds.min) / (bounds.max - bounds.min)) * (priceBottom - priceTop),
    yActivity: (value) => volumeBottom - (value / maxActivity) * volumeHeight,
  };

  const multiDay =
    count > 1 && brtDayMonth(candles[0].bucketStart) !== brtDayMonth(candles[count - 1].bucketStart);
  const maxTimeTicks = Math.min(5, Math.max(2, Math.floor(plotWidth / (multiDay ? 92 : 68))));
  const timeTickCount = Math.min(count, maxTimeTicks);
  const timeTickIndexes =
    timeTickCount <= 0
      ? []
      : timeTickCount === 1
        ? [0]
        : [
            ...new Set(
              Array.from({ length: timeTickCount }, (_, step) =>
                Math.round((step * (count - 1)) / (timeTickCount - 1)),
              ),
            ),
          ];

  const rawHigh = count > 0 ? Math.max(...candles.map((candle) => candle.high)) : 0;
  const rawLow = count > 0 ? Math.min(...candles.map((candle) => candle.low)) : 0;
  const first = candles[0];
  const last = candles[count - 1];
  const chartLabel =
    count > 0
      ? `${label}: ${count} candles de ${formatB3Price(first.open)} (${brtDateTime(first.bucketStart)}) ` +
        `a ${formatB3Price(last.close)} (${brtDateTime(last.bucketStart)}), ` +
        `máxima ${formatB3Price(rawHigh)}, mínima ${formatB3Price(rawLow)}.`
      : `${label}: sem candles.`;

  const handleMove = (event: MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || count === 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const index = Math.floor((svgX - plotLeft) / slot);
    const next = index >= 0 && index < count ? index : null;
    setHover((current) => (current === next ? current : next));
  };

  const activeCandle = activeIndex != null ? candles[activeIndex] : null;
  const activeActivity = activeIndex != null ? activity[activeIndex] : null;

  return (
    <div ref={host} className="relative w-full" style={{ minHeight: height }}>
      <svg
        role="img"
        aria-label={chartLabel}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        className="block w-full select-none"
        onMouseMove={handleMove}
        onMouseLeave={() => setHover(null)}
      >
        {/* Grade e eixo de preço */}
        {ticks.map((tick) => {
          const y = layout.yPrice(tick);
          return (
            <g key={tick}>
              <line
                x1={plotLeft}
                x2={plotRight}
                y1={y}
                y2={y}
                stroke={GRID_COLOR}
                strokeOpacity={0.55}
                strokeDasharray="2 3"
              />
              <text
                x={plotLeft - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize={10}
                fill={MUTED_COLOR}
                className="tabular-nums"
              >
                {formatB3Price(tick)}
              </text>
            </g>
          );
        })}

        {/* Separador do painel de atividade */}
        <line
          x1={plotLeft}
          x2={plotRight}
          y1={volumeBottom}
          y2={volumeBottom}
          stroke={GRID_COLOR}
          strokeOpacity={0.8}
        />

        {/* Candles + barras de negócios por candle */}
        {candles.map((candle, index) => {
          const up = candle.close >= candle.open;
          const color = up ? UP_COLOR : DOWN_COLOR;
          const x = layout.xAt(index);
          const bodyTop = layout.yPrice(Math.max(candle.open, candle.close));
          const bodyBottom = layout.yPrice(Math.min(candle.open, candle.close));
          const bodyHeight = Math.max(1, bodyBottom - bodyTop);
          const delta = activity[index];
          const barTop = delta != null && delta > 0 ? layout.yActivity(delta) : null;
          const highlighted = activeIndex === index;
          return (
            <g key={candle.bucketStart} opacity={activeIndex == null || highlighted ? 1 : 0.82}>
              <line
                x1={x}
                x2={x}
                y1={layout.yPrice(candle.high)}
                y2={layout.yPrice(candle.low)}
                stroke={color}
                strokeWidth={1}
              />
              <rect
                x={x - bodyWidth / 2}
                y={bodyTop}
                width={bodyWidth}
                height={bodyHeight}
                fill={color}
              />
              {barTop != null && (
                <rect
                  x={x - bodyWidth / 2}
                  y={barTop}
                  width={bodyWidth}
                  height={Math.max(1, volumeBottom - barTop)}
                  fill={color}
                  opacity={0.45}
                />
              )}
            </g>
          );
        })}

        {/* Eixo de tempo */}
        {timeTickIndexes.map((index) => {
          const x = layout.xAt(index);
          const text =
            (multiDay ? `${brtDayMonth(candles[index].bucketStart)} ` : '') +
            brtTime(candles[index].bucketStart);
          const anchor = x < plotLeft + 28 ? 'start' : x > plotRight - 28 ? 'end' : 'middle';
          return (
            <text
              key={`${index}-${candles[index].bucketStart}`}
              x={anchor === 'start' ? plotLeft : anchor === 'end' ? plotRight : x}
              y={height - 6}
              textAnchor={anchor}
              fontSize={10}
              fill={MUTED_COLOR}
              className="tabular-nums"
            >
              {text}
            </text>
          );
        })}

        {/* Crosshair + tooltip do candle sob o cursor */}
        {activeIndex != null && activeCandle && (
          <g pointerEvents="none">
            <line
              x1={layout.xAt(activeIndex)}
              x2={layout.xAt(activeIndex)}
              y1={priceTop}
              y2={volumeBottom}
              stroke={FOREGROUND_COLOR}
              strokeOpacity={0.4}
              strokeDasharray="3 3"
            />
            {(() => {
              const tipWidth = 174;
              const tipHeight = 64;
              const candleX = layout.xAt(activeIndex);
              const preferredX = candleX + 12;
              const tipX =
                preferredX + tipWidth > plotRight
                  ? Math.max(plotLeft, candleX - tipWidth - 12)
                  : preferredX;
              const tipY = priceTop + 4;
              const deltaText =
                activeActivity != null
                  ? `Negócios no candle: ${activeActivity.toLocaleString('pt-BR')}`
                  : activeCandle.trades != null
                    ? `Negócios (acum.): ${activeCandle.trades.toLocaleString('pt-BR')}`
                    : 'Negócios: —';
              return (
                <g>
                  <rect
                    x={tipX}
                    y={tipY}
                    width={tipWidth}
                    height={tipHeight}
                    rx={6}
                    fill="hsl(var(--card))"
                    stroke={GRID_COLOR}
                    strokeOpacity={0.9}
                  />
                  <text x={tipX + 8} y={tipY + 15} fontSize={10} fontWeight={600} fill={FOREGROUND_COLOR}>
                    {brtDateTime(activeCandle.bucketStart)} (BRT)
                  </text>
                  <text x={tipX + 8} y={tipY + 29} fontSize={10} fill={FOREGROUND_COLOR} className="tabular-nums">
                    A {formatB3Price(activeCandle.open)}  F {formatB3Price(activeCandle.close)}
                  </text>
                  <text x={tipX + 8} y={tipY + 42} fontSize={10} fill={FOREGROUND_COLOR} className="tabular-nums">
                    M {formatB3Price(activeCandle.high)}  m {formatB3Price(activeCandle.low)}
                  </text>
                  <text x={tipX + 8} y={tipY + 55} fontSize={10} fill={MUTED_COLOR} className="tabular-nums">
                    {deltaText}
                  </text>
                </g>
              );
            })()}
          </g>
        )}
      </svg>
    </div>
  );
};
