import { memo, useEffect, useRef, useState, type MouseEvent } from 'react';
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

const PADDING = { top: 14, right: 64, bottom: 24, left: 10 };
const GAP_PRICE_VOLUME = 8;
const VOLUME_RATIO = 0.16;
const VOLUME_LABEL_SPACE = 10;
const MIN_WIDTH = 260;
const DEFAULT_WIDTH = 640;

const UP_COLOR = 'hsl(152 72% 47%)';
const DOWN_COLOR = 'hsl(352 82% 62%)';
const NEUTRAL_COLOR = 'hsl(var(--accent))';
const GRID_COLOR = 'hsl(var(--border))';
const MUTED_COLOR = 'hsl(var(--muted-foreground))';
const FOREGROUND_COLOR = 'hsl(var(--foreground))';
const CARD_COLOR = 'hsl(var(--card))';
const SECONDARY_COLOR = 'hsl(var(--secondary))';

type Props = {
  candles: B3Candle[];
  /** Nome do ativo/período usado no texto acessível do gráfico. */
  label: string;
  /** Fechamento anterior (opcional): desenhado como linha de referência. */
  previousClose?: number | null;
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
  volumeDrawTop: number;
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
 * Memoizado: o pai atualiza o relógio/consultas sem redesenhar o SVG quando
 * as props (candles, rótulo, fechamento anterior, altura) não mudam.
 */
const B3CandlestickChartBase = ({ candles, label, previousClose = null, height = 320 }: Props) => {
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
  const volumeHeight = Math.max(20, Math.round(plotHeight * VOLUME_RATIO));
  const priceTop = plotTop;
  const volumeBottom = plotBottom;
  const volumeTop = volumeBottom - volumeHeight;
  const volumeDrawTop = volumeTop + VOLUME_LABEL_SPACE;
  const priceBottom = volumeTop - GAP_PRICE_VOLUME;

  const bounds = chartPriceBounds(candles, 0.1) ?? { min: 0, max: 1 };
  const ticks = chartPriceTicks(bounds, 5);
  const slot = count > 0 ? plotWidth / count : plotWidth;
  const bodyWidth = Math.max(1.5, Math.min(13, slot * 0.64));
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
    volumeDrawTop,
    volumeBottom,
    bounds,
    activity,
    maxActivity,
    xAt: (index) => plotLeft + slot * (index + 0.5),
    yPrice: (value) =>
      priceBottom - ((value - bounds.min) / (bounds.max - bounds.min)) * (priceBottom - priceTop),
    yActivity: (value) =>
      volumeBottom - (value / maxActivity) * Math.max(4, volumeBottom - volumeDrawTop),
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
  const lastUp = last ? last.close >= last.open : true;
  const lastColor = last ? (lastUp ? UP_COLOR : DOWN_COLOR) : NEUTRAL_COLOR;
  const lastY = last ? layout.yPrice(last.close) : 0;
  const prevCloseInRange =
    previousClose != null && previousClose > 0 && previousClose >= bounds.min && previousClose <= bounds.max
      ? previousClose
      : null;
  const prevCloseY = prevCloseInRange != null ? layout.yPrice(prevCloseInRange) : null;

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
        {/* Grade horizontal, eixo de preço (à direita) e linhas de tempo */}
        {timeTickIndexes.map((index) => {
          const x = layout.xAt(index);
          return (
            <line
              key={`vgrid-${index}`}
              x1={x}
              x2={x}
              y1={priceTop}
              y2={volumeBottom}
              stroke={GRID_COLOR}
              strokeOpacity={0.28}
              strokeDasharray="2 4"
            />
          );
        })}
        {ticks.map((tick) => {
          const y = layout.yPrice(tick);
          const hideLabel = last != null && Math.abs(y - lastY) < 11;
          return (
            <g key={tick}>
              <line
                x1={plotLeft}
                x2={plotRight}
                y1={y}
                y2={y}
                stroke={GRID_COLOR}
                strokeOpacity={0.5}
                strokeDasharray="2 4"
              />
              {!hideLabel && (
                <text
                  x={plotRight + 6}
                  y={y + 3.5}
                  textAnchor="start"
                  fontSize={10}
                  fill={MUTED_COLOR}
                  className="tabular-nums"
                >
                  {formatB3Price(tick)}
                </text>
              )}
            </g>
          );
        })}

        {/* Fechamento anterior (referência) */}
        {prevCloseY != null && (
          <g pointerEvents="none">
            <line
              x1={plotLeft}
              x2={plotRight}
              y1={prevCloseY}
              y2={prevCloseY}
              stroke={MUTED_COLOR}
              strokeOpacity={0.55}
              strokeDasharray="4 4"
            />
            <text
              x={plotLeft + 4}
              y={prevCloseY - 5}
              fontSize={9}
              fill={MUTED_COLOR}
              stroke={CARD_COLOR}
              strokeWidth={3}
              paintOrder="stroke"
            >
              Fech. ant. {formatB3Price(prevCloseInRange ?? 0)}
            </text>
          </g>
        )}

        {/* Separador e rótulo do painel de atividade */}
        <line
          x1={plotLeft}
          x2={plotRight}
          y1={volumeTop}
          y2={volumeTop}
          stroke={GRID_COLOR}
          strokeOpacity={0.7}
        />
        <text
          x={plotLeft + 2}
          y={volumeTop + 8}
          fontSize={8}
          letterSpacing="0.08em"
          fill={MUTED_COLOR}
          opacity={0.75}
          pointerEvents="none"
        >
          NEGÓCIOS
        </text>

        {/* Faixa de destaque do candle sob o cursor */}
        {activeIndex != null && (
          <rect
            x={plotLeft + slot * activeIndex}
            y={priceTop}
            width={slot}
            height={volumeBottom - priceTop}
            fill={FOREGROUND_COLOR}
            opacity={0.045}
            pointerEvents="none"
          />
        )}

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
          const dimmed = activeIndex != null && !highlighted;
          return (
            <g key={candle.bucketStart} opacity={dimmed ? 0.42 : 1} className="transition-opacity duration-150">
              <line
                x1={x}
                x2={x}
                y1={layout.yPrice(candle.high)}
                y2={layout.yPrice(candle.low)}
                stroke={color}
                strokeWidth={1.1}
                strokeLinecap="round"
              />
              <rect
                x={x - bodyWidth / 2}
                y={bodyTop}
                width={bodyWidth}
                height={bodyHeight}
                rx={Math.min(1, bodyWidth / 3)}
                fill={color}
              />
              {barTop != null && (
                <rect
                  x={x - bodyWidth / 2}
                  y={barTop}
                  width={bodyWidth}
                  height={Math.max(1, volumeBottom - barTop)}
                  rx={Math.min(1, bodyWidth / 3)}
                  fill={color}
                  opacity={highlighted ? 0.9 : 0.5}
                />
              )}
            </g>
          );
        })}

        {/* Linha do último preço + etiqueta no eixo direito */}
        {last != null && (
          <g pointerEvents="none">
            <line
              x1={plotLeft}
              x2={plotRight}
              y1={lastY}
              y2={lastY}
              stroke={lastColor}
              strokeOpacity={0.5}
              strokeDasharray="2 3"
            />
            <circle cx={layout.xAt(count - 1)} cy={lastY} r={2.5} fill={lastColor} />
            <rect
              x={plotRight + 3}
              y={lastY - 8}
              width={PADDING.right - 6}
              height={16}
              rx={3}
              fill={lastColor}
            />
            <text
              x={plotRight + 3 + (PADDING.right - 6) / 2}
              y={lastY + 3.5}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight={700}
              fill="hsl(var(--background))"
              className="tabular-nums"
            >
              {formatB3Price(last.close)}
            </text>
          </g>
        )}

        {/* Eixo de tempo */}
        {timeTickIndexes.map((index) => {
          const x = layout.xAt(index);
          const text =
            (multiDay ? `${brtDayMonth(candles[index].bucketStart)} ` : '') +
            brtTime(candles[index].bucketStart);
          const anchor = index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle';
          return (
            <text
              key={`${index}-${candles[index].bucketStart}`}
              x={anchor === 'start' ? plotLeft : anchor === 'end' ? plotRight : x}
              y={height - 7}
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
              strokeOpacity={0.35}
              strokeDasharray="3 3"
            />
            <line
              x1={plotLeft}
              x2={plotRight}
              y1={layout.yPrice(activeCandle.close)}
              y2={layout.yPrice(activeCandle.close)}
              stroke={FOREGROUND_COLOR}
              strokeOpacity={0.25}
              strokeDasharray="3 3"
            />
            {/* Etiqueta de preço do cursor no eixo direito */}
            <rect
              x={plotRight + 3}
              y={layout.yPrice(activeCandle.close) - 8}
              width={PADDING.right - 6}
              height={16}
              rx={3}
              fill={SECONDARY_COLOR}
              stroke={GRID_COLOR}
            />
            <text
              x={plotRight + 3 + (PADDING.right - 6) / 2}
              y={layout.yPrice(activeCandle.close) + 3.5}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight={600}
              fill={FOREGROUND_COLOR}
              className="tabular-nums"
            >
              {formatB3Price(activeCandle.close)}
            </text>
            {/* Etiqueta de horário do cursor no eixo inferior */}
            {(() => {
              const tagWidth = 82;
              const candleX = layout.xAt(activeIndex);
              const tagX = Math.min(Math.max(plotLeft, candleX - tagWidth / 2), plotRight - tagWidth);
              return (
                <g>
                  <rect x={tagX} y={height - 19} width={tagWidth} height={15} rx={3} fill={SECONDARY_COLOR} stroke={GRID_COLOR} />
                  <text
                    x={tagX + tagWidth / 2}
                    y={height - 8.5}
                    textAnchor="middle"
                    fontSize={9}
                    fontWeight={600}
                    fill={FOREGROUND_COLOR}
                    className="tabular-nums"
                  >
                    {brtDateTime(activeCandle.bucketStart)}
                  </text>
                </g>
              );
            })()}
            {(() => {
              const tipWidth = Math.min(206, Math.max(160, plotWidth - 8));
              const tipHeight = 80;
              const candleX = layout.xAt(activeIndex);
              const preferredX =
                candleX + 12 + tipWidth <= plotRight ? candleX + 12 : candleX - tipWidth - 12;
              const tipX = Math.min(Math.max(plotLeft, preferredX), plotRight - tipWidth);
              const tipY = priceTop + 4;
              const deltaText =
                activeActivity != null
                  ? `Negócios no candle: ${activeActivity.toLocaleString('pt-BR')}`
                  : activeCandle.trades != null
                    ? `Negócios (acum.): ${activeCandle.trades.toLocaleString('pt-BR')}`
                    : 'Negócios: —';
              const candleVar =
                activeCandle.open > 0 ? ((activeCandle.close - activeCandle.open) / activeCandle.open) * 100 : 0;
              const candleUp = activeCandle.close >= activeCandle.open;
              const varColor = candleUp ? UP_COLOR : DOWN_COLOR;
              const labelX = tipX + 10;
              const leftValX = tipX + tipWidth / 2 - 8;
              const rightLabelX = tipX + tipWidth / 2 + 4;
              const rightValX = tipX + tipWidth - 10;
              return (
                <g>
                  <rect
                    x={tipX}
                    y={tipY}
                    width={tipWidth}
                    height={tipHeight}
                    rx={8}
                    fill={CARD_COLOR}
                    fillOpacity={0.97}
                    stroke={GRID_COLOR}
                  />
                  <circle cx={labelX + 3} cy={tipY + 13} r={3} fill={varColor} />
                  <text x={labelX + 10} y={tipY + 16.5} fontSize={10} fontWeight={600} fill={FOREGROUND_COLOR}>
                    {brtDateTime(activeCandle.bucketStart)} (BRT)
                  </text>
                  <text
                    x={tipX + tipWidth - 10}
                    y={tipY + 16.5}
                    textAnchor="end"
                    fontSize={10}
                    fontWeight={600}
                    fill={varColor}
                    className="tabular-nums"
                  >
                    {`${candleVar > 0 ? '+' : ''}${candleVar.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`}
                  </text>
                  <line x1={labelX} x2={tipX + tipWidth - 10} y1={tipY + 24} y2={tipY + 24} stroke={GRID_COLOR} strokeOpacity={0.7} />
                  <text x={labelX} y={tipY + 39} fontSize={9.5} fill={MUTED_COLOR}>Abertura</text>
                  <text x={leftValX} y={tipY + 39} textAnchor="end" fontSize={10} fill={FOREGROUND_COLOR} className="tabular-nums">
                    {formatB3Price(activeCandle.open)}
                  </text>
                  <text x={rightLabelX} y={tipY + 39} fontSize={9.5} fill={MUTED_COLOR}>Fech.</text>
                  <text x={rightValX} y={tipY + 39} textAnchor="end" fontSize={10} fill={FOREGROUND_COLOR} className="tabular-nums">
                    {formatB3Price(activeCandle.close)}
                  </text>
                  <text x={labelX} y={tipY + 53} fontSize={9.5} fill={MUTED_COLOR}>Máxima</text>
                  <text x={leftValX} y={tipY + 53} textAnchor="end" fontSize={10} fill={FOREGROUND_COLOR} className="tabular-nums">
                    {formatB3Price(activeCandle.high)}
                  </text>
                  <text x={rightLabelX} y={tipY + 53} fontSize={9.5} fill={MUTED_COLOR}>Mín.</text>
                  <text x={rightValX} y={tipY + 53} textAnchor="end" fontSize={10} fill={FOREGROUND_COLOR} className="tabular-nums">
                    {formatB3Price(activeCandle.low)}
                  </text>
                  <text x={labelX} y={tipY + 69} fontSize={9.5} fill={MUTED_COLOR} className="tabular-nums">
                    {deltaText.length > 34 ? `${deltaText.slice(0, 33)}…` : deltaText}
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

export const B3CandlestickChart = memo(B3CandlestickChartBase);
B3CandlestickChart.displayName = 'B3CandlestickChart';
