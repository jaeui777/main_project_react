import React, { useState } from "react";

// 예시 배치: 실제 A/P 매핑은 설치 환경에 맞게 수정하세요.
const LAYOUT = [
  Array.from({ length: 7 }, (_, i) => ({
    id: `A${String(i + 1).padStart(2, "0")}`,
    aiId: `P${String(i * 2 + 1).padStart(2, "0")}`,
  })),
  Array.from({ length: 7 }, (_, i) => ({
    id: `A${String(i + 11).padStart(2, "0")}`,
    aiId: `P${String(i * 2 + 2).padStart(2, "0")}`,
  })),
];

export default function ParkingAnalysisPage() {
  const [jsonInput, setJsonInput] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [filter, setFilter] = useState("ALL");

  // JSON 입력 및 화면 그리기
  const handleDraw = () => {
    try {
      const parsed = JSON.parse(jsonInput);

      if (
        !parsed.parking ||
        !parsed.scan ||
        !Array.isArray(parsed.parking.vehicles) ||
        !Array.isArray(parsed.scan.vehicles)
      ) {
        throw new Error("올바른 주차 분석 결과 JSON이 아닙니다.");
      }

      const ids = [parsed.session_id, parsed.parking.session_id,
        parsed.scan.session_id].filter((id) => id != null);
      if (new Set(ids).size > 1) {
        throw new Error("scan과 parking의 session_id가 일치하지 않습니다.");
      }
      if ([...parsed.parking.vehicles, ...parsed.scan.vehicles].some(
        (v) => !v || typeof v !== "object" || Array.isArray(v)
      )) {
        throw new Error("차량 정보는 객체 배열이어야 합니다.");
      }
      setData(parsed);
      setError("");
      setSelectedId(null);
      setFilter("ALL");
    } catch (err) {
      setError("JSON 입력 오류: " + err.message);
    }
  };

  // 초기화
  const handleReset = () => {
    setJsonInput("");
    setData(null);
    setError("");
    setSelectedId(null);
    setFilter("ALL");
  };

  // 데이터 추출
  const vehicles = data?.parking?.vehicles ?? [];
  const scanVehicles = data?.scan?.vehicles ?? [];
  const remainingPlates = data?.parking?.remaining_plates ?? {};

  const parkedVehicles = vehicles.filter(
    (v) => v.parking_status === "PARKED"
  );

  const notParkedVehicles = vehicles.filter(
    (v) => v.parking_status === "NOT_PARKED"
  );

  const matchedVehicles = vehicles.filter(
    (v) => v.match_status === "MATCHED"
  );

  const unmatchedVehicles = vehicles.filter(
    (v) => v.match_status !== "MATCHED"
  );

  const recoveredVehicles = vehicles.filter(
    (v) => v.tracking_status === "RECOVERED"
  );

  const uncertainVehicles = vehicles.filter(
    (v) => v.identity_uncertain === true
  );

  const totalGaps = vehicles.reduce(
    (sum, v) => sum + (v.tracking_gaps?.length ?? 0),
    0
  );

  const matchingRate = vehicles.length
    ? (matchedVehicles.length / vehicles.length) * 100
    : 0;

  const parkingRate = vehicles.length
    ? (parkedVehicles.length / vehicles.length) * 100
    : 0;

  const ocrSuccess = scanVehicles.filter(
    (v) => v.ocr_status === "OK"
  ).length;

  const ocrRate = scanVehicles.length
    ? (ocrSuccess / scanVehicles.length) * 100
    : 0;

  // 차량 필터링
  const filteredVehicles = vehicles.filter((v) => {
    switch (filter) {
      case "PARKED":
        return v.parking_status === "PARKED";
      case "NOT_PARKED":
        return v.parking_status === "NOT_PARKED";
      case "MATCHED":
        return v.match_status === "MATCHED";
      case "UNMATCHED":
        return v.match_status !== "MATCHED";
      default:
        return true;
    }
  });

  const selectedVehicle = vehicles.find(
    (v) => v.vehicle_id === selectedId
  );

  // 실제 데이터에 존재하는 주차면만 추출
  const occupiedSpaces = [
    ...new Set(
      parkedVehicles.flatMap(
        (v) => v.parking_space_ids ?? []
      )
    ),
  ].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );

  // 주차면 점유는 매번 입력 JSON에서 계산합니다.
  const layoutIds = new Set(LAYOUT.flat().map((space) => space.aiId));
  const occupantsBySpace = new Map();
  for (const vehicle of parkedVehicles) {
    for (const spaceId of Array.from(new Set(vehicle.parking_space_ids ?? []))) {
      if (!occupantsBySpace.has(spaceId)) occupantsBySpace.set(spaceId, []);
      occupantsBySpace.get(spaceId).push(vehicle);
    }
  }
  const mappedOccupiedCount = occupiedSpaces.filter((id) => layoutIds.has(id)).length;
  const outsideLayout = occupiedSpaces.filter((id) => !layoutIds.has(id));

  // 바운딩 박스 좌표 검증
  const isValidBox = (box) =>
    Array.isArray(box) &&
    box.length === 4 &&
    box.every(Number.isFinite) &&
    box[2] > box[0] &&
    box[3] > box[1];

  const mapVehicles = vehicles.filter((v) =>
    isValidBox(v.last_box)
  );

  // 영상 해상도 정보가 없으므로 좌표 범위에 맞춰 표시
  const mapWidth = Math.max(
    100,
    ...mapVehicles.map((v) => v.last_box[2] + 40)
  );

  const mapHeight = Math.max(
    100,
    ...mapVehicles.map((v) => v.last_box[3] + 40)
  );

  const maxTime = Math.max(
    1,
    ...vehicles.map((v) => v.last_seen_sec ?? 0)
  );

  const formatSec = (value) =>
    Number.isFinite(value)
      ? `${value.toFixed(3)}초`
      : "-";

  const getVehicleColor = (v) =>
    v.parking_status === "PARKED"
      ? "#10b981"
      : "#f59e0b";

  const getTrackingLabel = (status) => {
    const labels = {
      TRACKED: "정상 추적",
      RECOVERED: "추적 복구",
      LOST: "추적 유실",
    };

    return labels[status] ?? status ?? "-";
  };

  // 공통 통계 카드
  const StatCard = ({
    label,
    value,
    description,
    color,
    symbol,
  }) => (
    <div className="cg-stat-card">
      <div className="cg-stat-header">
        <span>{label}</span>
        <div
          className="cg-stat-icon"
          style={{
            color,
            backgroundColor: `${color}15`,
          }}
        >
          {symbol}
        </div>
      </div>

      <div className="cg-stat-value" style={{ color }}>
        {value}
      </div>

      <div className="cg-stat-description">
        {description}
      </div>
    </div>
  );

  // 공통 상태 표시
  const Badge = ({ children, type = "gray" }) => (
    <span className={`cg-badge cg-badge-${type}`}>
      {children}
    </span>
  );

  // 공통 진행률
  const Progress = ({ label, value, color, detail }) => (
    <div className="cg-progress-item">
      <div className="cg-progress-header">
        <span>{label}</span>
        <strong>{detail.startsWith("0 / 0") ? "—" : `${value.toFixed(1)}%`}</strong>
      </div>

      <div className="cg-progress-track">
        <div
          className="cg-progress-fill"
          style={{
            width: `${value}%`,
            backgroundColor: color,
          }}
        />
      </div>

      <div className="cg-muted">{detail}</div>
    </div>
  );

  return (
    <div className="cg-root">
      <style>{`
        .cg-root {
          --primary: #2563eb;
          --green: #10b981;
          --orange: #f59e0b;
          --text: #172033;
          --muted: #64748b;
          --border: #e2e8f0;
          background: #f5f7fb;
          min-height: 100vh;
          font-family: Pretendard, "Noto Sans KR",
            -apple-system, BlinkMacSystemFont,
            "Segoe UI", sans-serif;
          color: var(--text);
          font-size: 14px;
        }

        .cg-root * {
          box-sizing: border-box;
        }

        .cg-root button,
        .cg-root textarea,
        .cg-root select {
          font: inherit;
        }

        .cg-root button {
          cursor: pointer;
        }

        .cg-header {
          background: #ffffff;
          border-bottom: 1px solid var(--border);
          padding: 20px 36px;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 20px;
        }

        .cg-brand {
          display: flex;
          align-items: center;
          gap: 13px;
        }

        .cg-logo {
          width: 44px;
          height: 44px;
          border-radius: 13px;
          background: #2563eb;
          color: white;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 25px;
          font-weight: 800;
        }

        .cg-brand-name {
          font-size: 21px;
          font-weight: 800;
          letter-spacing: -0.8px;
        }

        .cg-brand-desc {
          color: var(--muted);
          font-size: 12px;
          margin-top: 3px;
        }

        .cg-header-status {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 13px;
          color: var(--muted);
        }

        .cg-status-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
        }

        .cg-container {
          max-width: 1600px;
          margin: auto;
          padding: 32px;
        }

        .cg-page-title {
          font-size: 29px;
          letter-spacing: -1px;
          margin: 0 0 8px;
          font-weight: 800;
        }

        .cg-page-desc {
          color: var(--muted);
          margin: 0 0 26px;
          line-height: 1.7;
        }

        .cg-panel {
          background: white;
          border: 1px solid var(--border);
          border-radius: 16px;
          padding: 24px;
          box-shadow: 0 3px 12px rgba(15, 23, 42, 0.025);
          min-width: 0;
        }

        .cg-panel-title {
          font-size: 17px;
          font-weight: 750;
          letter-spacing: -0.4px;
          margin: 0;
        }

        .cg-panel-desc {
          margin: 7px 0 20px;
          color: var(--muted);
          font-size: 13px;
          line-height: 1.6;
        }

        .cg-input-panel {
          margin-bottom: 24px;
        }

        .cg-textarea {
          display: block;
          width: 100%;
          min-height: 210px;
          resize: vertical;
          padding: 18px;
          background: #f8fafc;
          color: #334155;
          border: 1px solid #dbe3ee;
          border-radius: 10px;
          outline: none;
          font-family: Consolas, monospace !important;
          font-size: 13px !important;
          line-height: 1.7;
          tab-size: 2;
          transition: 0.2s;
        }

        .cg-textarea:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 3px #2563eb15;
          background: white;
        }

        .cg-input-footer {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
          margin-top: 15px;
          flex-wrap: wrap;
        }

        .cg-buttons {
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .cg-button {
          padding: 11px 19px;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: white;
          color: #475569;
          font-weight: 650 !important;
          transition: 0.2s;
        }

        .cg-button:hover {
          background: #f1f5f9;
        }

        .cg-button-primary {
          background: #2563eb;
          color: white;
          border-color: #2563eb;
        }

        .cg-button-primary:hover {
          background: #1d4ed8;
        }

        .cg-button:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }

        .cg-error {
          margin-top: 14px;
          padding: 14px;
          border-radius: 8px;
          border: 1px solid #fecaca;
          color: #b91c1c;
          background: #fef2f2;
          overflow-wrap: anywhere;
        }

        .cg-empty {
          min-height: 250px;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          gap: 12px;
          color: var(--muted);
          border: 2px dashed #dbe3ee;
          border-radius: 15px;
          background: #ffffff80;
          padding: 25px;
        }

        .cg-empty-icon {
          width: 65px;
          height: 65px;
          display: grid;
          place-items: center;
          border-radius: 18px;
          background: #e8efff;
          font-size: 32px;
          color: #2563eb;
        }

        .cg-session {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 12px;
          margin: 28px 0 18px;
        }

        .cg-session-id {
          font-family: Consolas, monospace;
          color: var(--muted);
          font-size: 12px;
          overflow-wrap: anywhere;
        }

        .cg-stat-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 16px;
          margin-bottom: 22px;
        }

        .cg-stat-card {
          background: white;
          border: 1px solid var(--border);
          border-radius: 14px;
          padding: 20px;
          box-shadow: 0 3px 12px rgba(15, 23, 42, 0.025);
        }

        .cg-stat-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          color: #64748b;
          font-weight: 600;
          font-size: 13px;
          gap: 10px;
        }

        .cg-stat-icon {
          width: 39px;
          height: 39px;
          display: grid;
          place-items: center;
          border-radius: 10px;
          font-size: 19px;
          font-weight: bold;
          flex-shrink: 0;
        }

        .cg-stat-value {
          font-size: 35px;
          font-weight: 800;
          letter-spacing: -1.5px;
          margin: 11px 0 9px;
        }

        .cg-stat-description {
          font-size: 12px;
          color: var(--muted);
          line-height: 1.6;
        }

        .cg-grid {
          display: grid;
          grid-template-columns: minmax(0, 1.65fr)
            minmax(0, 1fr);
          gap: 20px;
          margin-bottom: 20px;
        }

        .cg-map {
          background: #111827;
          border-radius: 12px;
          overflow: hidden;
          min-height: 220px;
        }

        .cg-map svg {
          display: block;
          width: 100%;
          height: auto;
          max-height: 530px;
        }

        .cg-legend {
          display: flex;
          gap: 18px;
          flex-wrap: wrap;
          margin-top: 17px;
          font-size: 12px;
          color: var(--muted);
        }

        .cg-legend-item {
          display: flex;
          align-items: center;
          gap: 7px;
        }

        .cg-legend-dot {
          width: 9px;
          height: 9px;
          border-radius: 3px;
        }

        .cg-muted {
          color: var(--muted);
          font-size: 12px;
          line-height: 1.6;
        }

        .cg-progress-item {
          margin-bottom: 25px;
        }

        .cg-progress-header {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 10px;
          font-size: 13px;
          font-weight: 650;
        }

        .cg-progress-track {
          height: 9px;
          border-radius: 20px;
          overflow: hidden;
          background: #edf1f6;
          margin-bottom: 8px;
        }

        .cg-progress-fill {
          height: 100%;
          border-radius: 20px;
          transition: width 0.4s ease;
        }

        .cg-divider {
          height: 1px;
          background: var(--border);
          margin: 20px 0;
        }

        .cg-info-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin: 15px 0;
          font-size: 13px;
          color: #64748b;
        }

        .cg-info-row strong {
          color: var(--text);
        }

        .cg-badge {
          display: inline-flex;
          align-items: center;
          border-radius: 6px;
          padding: 5px 9px;
          font-size: 11px;
          font-weight: 650;
          white-space: nowrap;
        }

        .cg-badge-green {
          background: #dcfce7;
          color: #15803d;
        }

        .cg-badge-blue {
          background: #dbeafe;
          color: #1d4ed8;
        }

        .cg-badge-orange {
          background: #fef3c7;
          color: #b45309;
        }

        .cg-badge-gray {
          background: #f1f5f9;
          color: #64748b;
        }

        .cg-badge-red {
          background: #fee2e2;
          color: #b91c1c;
        }

        .cg-parking-grid {
          display: grid;
          grid-template-columns: repeat(
            auto-fit, minmax(145px, 1fr)
          );
          gap: 12px;
        }

        .cg-parking-space {
          background: #f0fdf8;
          border: 1px solid #bbf7d0;
          border-radius: 11px;
          padding: 16px;
          text-align: left;
          transition: 0.2s;
          color: var(--text);
        }

        .cg-parking-space:hover {
          transform: translateY(-2px);
          border-color: #10b981;
        }

        .cg-parking-space.active {
          outline: 2px solid #2563eb;
          outline-offset: 2px;
        }

        .cg-space-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
        }

        .cg-space-id {
          font-weight: 800;
          font-size: 17px;
        }

        .cg-car-icon {
          display: block;
          margin: 17px auto 14px;
          color: #10b981;
        }

        .cg-plate {
          font-size: 14px;
          font-weight: 750;
          letter-spacing: 0.5px;
        }

        .cg-table-wrapper {
          overflow-x: auto;
        }

        .cg-table {
          width: 100%;
          border-collapse: collapse;
          white-space: nowrap;
          text-align: left;
          font-size: 13px;
        }

        .cg-table th {
          background: #f8fafc;
          padding: 13px 15px;
          color: var(--muted);
          font-weight: 650;
          font-size: 12px;
          border-bottom: 1px solid var(--border);
        }

        .cg-table td {
          padding: 15px;
          border-bottom: 1px solid #eef2f7;
        }

        .cg-table tbody tr {
          transition: background 0.15s;
        }

        .cg-clickable {
          cursor: pointer;
        }

        .cg-clickable:hover {
          background: #f8fafc;
        }

        .cg-table tbody tr.cg-selected {
          background: #eff6ff;
        }

        .cg-section {
          margin-bottom: 20px;
        }

        .cg-table-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          margin-bottom: 20px;
          flex-wrap: wrap;
        }

        .cg-select {
          border: 1px solid var(--border);
          border-radius: 8px;
          color: #475569;
          background: white;
          padding: 9px 14px;
          outline: none;
        }

        .cg-detail-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 12px;
        }

        .cg-detail-item {
          background: #f8fafc;
          border: 1px solid #edf2f7;
          border-radius: 9px;
          padding: 14px;
          min-width: 0;
        }

        .cg-detail-label {
          color: var(--muted);
          font-size: 12px;
          margin-bottom: 9px;
        }

        .cg-detail-value {
          font-weight: 750;
          overflow-wrap: anywhere;
        }

        .cg-timeline-axis {
          display: flex;
          justify-content: space-between;
          margin: 0 0 12px 130px;
          color: var(--muted);
          font-size: 11px;
        }

        .cg-timeline-row {
          display: grid;
          grid-template-columns: 115px minmax(0, 1fr);
          align-items: center;
          gap: 15px;
          margin: 15px 0;
        }

        .cg-timeline-label {
          font-size: 12px;
          font-weight: 700;
        }

        .cg-timeline-track {
          position: relative;
          height: 29px;
          background: #f1f5f9;
          border-radius: 6px;
        }

        .cg-timeline-bar {
          position: absolute;
          height: 100%;
          min-width: 2px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: white;
          font-size: 11px;
          font-weight: 650;
          overflow: hidden;
          white-space: nowrap;
        }

        .cg-gap-marker {
          position: absolute;
          top: 0;
          height: 100%;
          background: #ef4444;
          z-index: 2;
          min-width: 3px;
        }

        /* 실제 주차장 배치도: 2행 7열, 가운데 통행로 */
        .cg-layout-scroll { overflow-x: auto; }
        .cg-layout {
          min-width: 770px;
          padding: 18px;
          border-radius: 14px;
          background: #25313e;
          color: #e2e8f0;
        }
        .cg-layout-row {
          display: grid;
          grid-template-columns: repeat(7, minmax(0, 1fr));
          gap: 8px;
        }
        .cg-layout-zone { font-size: 12px; letter-spacing: 2px; margin-bottom: 12px; color: #becbd6; }
        .cg-layout-space {
          min-width: 0;
          min-height: 112px;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 10px 5px;
          border: 1px dashed #8394a5;
          border-radius: 7px;
          background: #354150;
          color: #e2e8f0;
          text-align: center;
        }
        .cg-layout-space.occupied { background: #195440; border: 1px solid #8db3a6; }
        .cg-layout-space.conflict { border: 2px solid #f87171; }
        .cg-layout-space.active { outline: 2px solid #60a5fa; outline-offset: 2px; }
        .cg-layout-space:disabled { cursor: default; opacity: 1; }
        .cg-layout-space-id { font-weight: 800; font-size: 15px; }
        .cg-layout-ai-id { font-size: 10px; color: #c5d2db; }
        .cg-layout-car {
          width: 100%; min-height: 34px; padding: 5px 3px;
          border-radius: 9px; background: #d1e9e3; color: #213746;
          font-size: 12px; font-weight: 800; display: flex;
          align-items: center; justify-content: center; gap: 3px;
          overflow-wrap: anywhere;
        }
        .cg-layout-car.unmatched { background: #f2c46c; }
        .cg-layout-wheel { width: 6px; height: 20px; border-radius: 2px; background: #536678; flex-shrink: 0; }
        .cg-layout-note { font-size: 10px; color: #c5d2db; }
        .cg-layout-road { display: flex; align-items: center; gap: 12px; height: 53px; color: #b3c1ce; font-size: 11px; }
        .cg-layout-road-line { flex: 1; border-top: 2px dashed #879aaa; }
        .cg-moving-list { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 15px; }
        .cg-footer {
          padding: 12px 0 30px;
          text-align: center;
          color: #94a3b8;
          font-size: 12px;
        }

        @media (max-width: 1100px) {
          .cg-grid {
            grid-template-columns: 1fr;
          }

          .cg-stat-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }

        @media (max-width: 650px) {
          .cg-container {
            padding: 17px;
          }

          .cg-header {
            padding: 15px 18px;
          }

          .cg-header-status {
            display: none;
          }

          .cg-panel {
            padding: 17px;
          }

          .cg-stat-grid {
            gap: 10px;
          }

          .cg-stat-card {
            padding: 14px;
          }

          .cg-stat-value {
            font-size: 28px;
          }

          .cg-page-title {
            font-size: 24px;
          }

          .cg-detail-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }

          .cg-parking-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }

          .cg-timeline-row {
            grid-template-columns: 80px minmax(0, 1fr);
            gap: 10px;
          }

          .cg-timeline-axis {
            margin-left: 90px;
          }
        }
      `}</style>

      {/* 상단 헤더 */}
      <header className="cg-header">
        <div className="cg-brand">
          <div className="cg-logo">P</div>

          <div>
            <div className="cg-brand-name">ChaGok</div>
            <div className="cg-brand-desc">
              Intelligent Parking Management
            </div>
          </div>
        </div>

        <div className="cg-header-status">
          <span
            className="cg-status-dot"
            style={{
              background: data ? "#10b981" : "#94a3b8",
            }}
          />

          {data ? "분석 데이터 불러오기 완료" : "데이터 입력 대기"}
        </div>
      </header>

      <main className="cg-container">
        <h1 className="cg-page-title">
          차량 추적 및 주차 분석
        </h1>

        <p className="cg-page-desc">
          AI 차량 탐지, 번호판 인식, 차량 매핑 및 주차 분석
          결과를 한눈에 확인합니다.
        </p>

        {/* JSON 입력 영역 */}
        <section className="cg-panel cg-input-panel">
          <h2 className="cg-panel-title">
            분석 결과 데이터 입력
          </h2>

          <p className="cg-panel-desc">
            Python 또는 Spring 서버에서 반환된 전체 JSON
            데이터를 입력하고 그리기 버튼을 클릭하세요.
          </p>

          <textarea
            className="cg-textarea"
            value={jsonInput}
            spellCheck={false}
            onChange={(e) => setJsonInput(e.target.value)}
            placeholder={`{
  "session_id": "...",
  "parking": {
    "matches": {},
    "vehicles": [],
    "remaining_plates": {}
  },
  "scan": {
    "scan_results": {},
    "vehicles": []
  }
}`}
          />

          <div className="cg-input-footer">
            <span className="cg-muted">
              {jsonInput.length.toLocaleString()} Characters · JSON
            </span>

            <div className="cg-buttons">
              <button
                className="cg-button"
                onClick={handleReset}
              >
                초기화
              </button>

              <button
                className="cg-button cg-button-primary"
                onClick={handleDraw}
                disabled={!jsonInput.trim()}
              >
                ▦ 데이터 그리기
              </button>
            </div>
          </div>

          {error && (
            <div className="cg-error">{error}</div>
          )}
        </section>

        {/* 입력 전 초기 화면 */}
        {!data && (
          <div className="cg-empty">
            <div className="cg-empty-icon">▥</div>

            <strong
              style={{
                color: "#334155",
                fontSize: "17px",
              }}
            >
              분석 결과를 기다리고 있습니다.
            </strong>

            <span>
              JSON 데이터를 입력하면 차량 추적 및 주차 분석
              대시보드가 생성됩니다.
            </span>
          </div>
        )}

        {data && (
          <>
            {/* 세션 정보 */}
            <div className="cg-session">
              <div>
                <h2 className="cg-panel-title">
                  주차 영상 분석 결과
                </h2>

                <div
                  className="cg-session-id"
                  style={{ marginTop: 8 }}
                >
                  SESSION · {data.session_id ?? "-"}
                </div>
              </div>

              <Badge type="green">데이터 로드 완료</Badge>
            </div>

            <p className="cg-muted">{vehicles.length ? `내부 영상 마지막 탐지 시점 약 ${Math.max(...vehicles.map((v) => v.last_seen_sec ?? 0)).toFixed(2)}초` : "내부 차량 분석 결과 대기 중"}</p>
            {/* 상단 핵심 통계 */}
            <div className="cg-stat-grid">
              <StatCard
                label="전체 탐지 차량"
                value={`${vehicles.length}대`}
                description="내부 카메라 차량 분석 결과"
                color="#2563eb"
                symbol="▣"
              />

              <StatCard
                label="주차 완료"
                value={`${parkedVehicles.length}대`}
                description={`탐지 차량 중 ${parkingRate.toFixed(
                  1
                )}% 주차 완료`}
                color="#059669"
                symbol="P"
              />

              <StatCard
                label="미주차 차량"
                value={`${notParkedVehicles.length}대`}
                description="주차가 확정되지 않은 차량"
                color="#d97706"
                symbol="↗"
              />

              <StatCard
                label="번호판 인식"
                value={`${ocrSuccess}대`}
                description={`전체 OCR 대상 ${scanVehicles.length}대`}
                color="#2563eb"
                symbol="▤"
              />
              <StatCard
                label="매칭 성공"
                value={`${matchedVehicles.length}대`}
                description="번호판과 내부 차량 연결 완료"
                color="#059669"
                symbol="✓"
              />
              <StatCard
                label="미매칭 차량"
                value={`${unmatchedVehicles.length}대`}
                description="번호판과 연결되지 않은 차량"
                color="#dc2626"
                symbol="!"
              />
            </div>
            <div className="cg-stat-grid">
              <StatCard
                label="추적 복구 차량"
                value={`${recoveredVehicles.length}대`}
                description="추적 유실 후 다시 식별된 차량"
                color="#4f46e5"
                symbol="↻"
              />

              <StatCard
                label="점유 확인 주차면"
                value={`${occupiedSpaces.length}칸`}
                description="분석 결과로 확인된 점유 주차면"
                color="#059669"
                symbol="▦"
              />

              <StatCard
                label="번호판 매핑 대기"
                value={`${Object.keys(remainingPlates).length}대`}
                description="FIFO 대기열에 남은 번호판"
                color="#64748b"
                symbol="≡"
              />
            </div>

            {/* 주차면 배치도: JSON의 parking_space_ids와 연결 */}
            <section className="cg-panel cg-section">
              <div className="cg-table-header">
                <div>
                  <h2 className="cg-panel-title">주차 위치 현황</h2>
                  <p className="cg-muted">ZONE A · 2행 7열 예시 배치</p>
                </div>
                <Badge type="green">점유 확인 {mappedOccupiedCount} / {LAYOUT.flat().length}면</Badge>
              </div>
              <div className="cg-layout-scroll">
                <div className="cg-layout">
                  <div className="cg-layout-zone">ZONE A</div>
                  {LAYOUT.map((row, rowIndex) => (
                    <React.Fragment key={rowIndex}>
                      {rowIndex === 1 && (
                        <div className="cg-layout-road">
                          <span>ENTRY</span>
                          <div className="cg-layout-road-line" />
                          <span>→</span>
                        </div>
                      )}
                      <div className="cg-layout-row">
                        {row.map((space) => {
                          const occupants = occupantsBySpace.get(space.aiId) ?? [];
                          const occupied = occupants.length > 0;
                          const active = occupants.some((v) => v.vehicle_id === selectedId);
                          return (
                            <button
                              type="button"
                              key={space.id}
                              disabled={!occupied}
                              className={`cg-layout-space ${occupied ? "occupied" : ""} ${active ? "active" : ""} ${occupants.length > 1 ? "conflict" : ""}`}
                              onClick={() => {
                                const current = occupants.findIndex((v) => v.vehicle_id === selectedId);
                                setSelectedId(occupants[(current + 1) % occupants.length].vehicle_id);
                              }}
                              title={`${space.id} / ${space.aiId}: ${occupied ? occupants.map((v) => v.plate ?? "미매칭").join(", ") : "미확인"}`}
                            >
                              <span className="cg-layout-space-id">{space.id}</span>
                              <span className="cg-layout-ai-id">{space.aiId}</span>
                              {occupied ? (
                                <>
                                  {occupants.map((vehicle) => {
                                    const matched = vehicle.match_status === "MATCHED" && !!vehicle.plate;
                                    return (
                                      <div key={vehicle.vehicle_id} className={`cg-layout-car ${matched ? "" : "unmatched"}`}>
                                        <span className="cg-layout-wheel" />
                                        <span>{matched ? vehicle.plate : "미매칭"}</span>
                                        <span className="cg-layout-wheel" />
                                      </div>
                                    );
                                  })}
                                  <span className="cg-layout-note">ID {occupants.map((v) => v.vehicle_id).join(", ")}</span>
                                  {occupants.length > 1 && <Badge type="red">중복 점유</Badge>}
                                </>
                              ) : <span className="cg-layout-note">미확인</span>}
                            </button>
                          );
                        })}
                      </div>
                    </React.Fragment>
                  ))}
                </div>
              </div>
              <div className="cg-legend">
                {[["#d1e9e3", "번호판 매칭"], ["#f2c46c", "미매칭 주차"], ["#94a3b8", "미확인"]].map(([color, label]) => (
                  <div className="cg-legend-item" key={label}>
                    <span className="cg-legend-dot" style={{ background: color }} />{label}
                  </div>
                ))}
              </div>
              <div className="cg-moving-list">
                <span className="cg-muted">미주차 차량 {notParkedVehicles.length}대</span>
                {notParkedVehicles.map((v) => (
                  <button type="button" key={v.vehicle_id} className="cg-button" onClick={() => setSelectedId(v.vehicle_id)}>
                    {v.plate ?? `ID ${v.vehicle_id}`} · {formatSec(v.stationary_sec)}
                  </button>
                ))}
              </div>
              {outsideLayout.length > 0 && (
                <div className="cg-error">배치도에 없는 점유 주차면: {outsideLayout.join(", ")} · LAYOUT 설정을 확인하세요.</div>
              )}
              <p className="cg-muted">※ A/P 연결은 예시 설정입니다. JSON에 점유 정보가 없는 주차면은 빈자리가 아닌 미확인으로 표시합니다.</p>
            </section>

            <div className="cg-grid">
              {/* 차량 좌표 시각화 */}
              <section className="cg-panel">
                <h2 className="cg-panel-title">
                  차량 좌표 시각화 (원본 영상 기준)
                </h2>

                <p className="cg-panel-desc">
                  last_box 좌표를 기반으로 마지막 탐지 위치를
                  표시합니다.
                </p>

                <div className="cg-map">
                  <svg
                    viewBox={`0 0 ${mapWidth} ${mapHeight}`}
                    xmlns="http://www.w3.org/2000/svg"
                    aria-label="차량 마지막 탐지 위치"
                  >
                    <defs>
                      <pattern
                        id="cg-grid-pattern"
                        width="45"
                        height="45"
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d="M 45 0 L 0 0 0 45"
                          fill="none"
                          stroke="#334155"
                          strokeWidth="0.8"
                        />
                      </pattern>
                    </defs>

                    <rect
                      width={mapWidth}
                      height={mapHeight}
                      fill="#111827"
                    />

                    <rect
                      width={mapWidth}
                      height={mapHeight}
                      fill="url(#cg-grid-pattern)"
                    />

                    {mapVehicles.map((vehicle) => {
                      const [x1, y1, x2, y2] =
                        vehicle.last_box;

                      const width = x2 - x1;
                      const height = y2 - y1;

                      const color = getVehicleColor(vehicle);

                      const isSelected =
                        selectedId === vehicle.vehicle_id;

                      const label = vehicle.plate
                        ? vehicle.plate
                        : `Vehicle ${vehicle.vehicle_id}`;

                      return (
                        <g
                          key={vehicle.vehicle_id}
                          onClick={() =>
                            setSelectedId(vehicle.vehicle_id)
                          }
                          style={{ cursor: "pointer" }}
                        >
                          <title>
                            {`${label} / ID ${vehicle.vehicle_id}`}
                          </title>

                          <rect
                            x={x1}
                            y={y1}
                            width={width}
                            height={height}
                            rx="9"
                            fill={color}
                            fillOpacity={
                              isSelected ? 0.3 : 0.13
                            }
                            stroke={
                              isSelected ? "#60a5fa" : color
                            }
                            strokeWidth={isSelected ? 4 : 2}
                          />

                          <rect
                            x={x1}
                            y={Math.max(0, y1 - 29)}
                            width={Math.max(
                              140,
                              label.length * 13 + 20
                            )}
                            height="28"
                            rx="5"
                            fill={color}
                          />

                          <text
                            x={x1 + 10}
                            y={Math.max(20, y1 - 9)}
                            fill="white"
                            fontSize="15"
                            fontWeight="700"
                          >
                            {label}
                          </text>

                          <text
                            x={x1 + width / 2}
                            y={y1 + height / 2}
                            fill="white"
                            fontSize="20"
                            fontWeight="700"
                            textAnchor="middle"
                          >
                            ID {vehicle.vehicle_id}
                          </text>

                          <text
                            x={x1 + width / 2}
                            y={y1 + height / 2 + 25}
                            fill="#cbd5e1"
                            fontSize="16"
                            textAnchor="middle"
                          >
                            {vehicle.parking_space_ids?.length
                              ? vehicle.parking_space_ids.join(", ")
                              : "NOT PARKED"}
                          </text>

                          <circle
                            cx={x1 + width / 2}
                            cy={y2 - 9}
                            r="4"
                            fill={color}
                          />

                          {vehicle.identity_uncertain && (
                            <circle
                              cx={x2 - 12}
                              cy={y1 + 12}
                              r="7"
                              fill="#ef4444"
                            />
                          )}
                        </g>
                      );
                    })}

                    {mapVehicles.length === 0 && (
                      <text
                        x={mapWidth / 2}
                        y={mapHeight / 2}
                        textAnchor="middle"
                        fill="#94a3b8"
                        fontSize="9"
                      >
                        좌표 데이터 없음
                      </text>
                    )}
                  </svg>
                </div>

                <div className="cg-legend">
                  <div className="cg-legend-item">
                    <span
                      className="cg-legend-dot"
                      style={{ background: "#10b981" }}
                    />
                    주차 완료
                  </div>

                  <div className="cg-legend-item">
                    <span
                      className="cg-legend-dot"
                      style={{ background: "#f59e0b" }}
                    />
                    미주차
                  </div>

                  <div className="cg-legend-item">
                    <span
                      className="cg-legend-dot"
                      style={{ background: "#60a5fa" }}
                    />
                    선택 차량
                  </div>
                </div>

                <p
                  className="cg-muted"
                  style={{ marginBottom: 0 }}
                >
                  ※ 실제 영상과 주차면 좌표가 제공되지 않아
                  차량 바운딩 박스만 시각화합니다.
                  차량을 클릭하면 상세 정보를 확인할 수 있습니다.
                </p>
              </section>

              {/* 분석 현황 */}
              <section className="cg-panel">
                <h2 className="cg-panel-title">
                  AI 분석 현황
                </h2>

                <p className="cg-panel-desc">
                  번호판 인식 및 차량 분석 결과
                </p>

                <Progress
                  label="OCR 번호판 인식 성공률"
                  value={ocrRate}
                  color="#2563eb"
                  detail={`${ocrSuccess} / ${scanVehicles.length}대 인식 성공`}
                />

                <Progress
                  label="차량 번호판 매핑률"
                  value={matchingRate}
                  color="#8b5cf6"
                  detail={`${matchedVehicles.length} / ${vehicles.length}대 매핑 완료`}
                />

                <Progress
                  label="차량 주차 완료 비율"
                  value={parkingRate}
                  color="#10b981"
                  detail={`${parkedVehicles.length} / ${vehicles.length}대 주차 완료`}
                />

                <div className="cg-divider" />

                <div className="cg-info-row">
                  <span>정상 추적 차량</span>
                  <strong>
                    {
                      vehicles.filter(
                        (v) =>
                          v.tracking_status === "TRACKED"
                      ).length
                    }대
                  </strong>
                </div>

                <div className="cg-info-row">
                  <span>추적 복구 차량</span>
                  <strong>{recoveredVehicles.length}대</strong>
                </div>

                <div className="cg-info-row">
                  <span>전체 추적 유실 기록</span>
                  <strong>{totalGaps}회</strong>
                </div>

                <div className="cg-info-row">
                  <span>차량 식별 불확실</span>

                  <Badge
                    type={
                      uncertainVehicles.length
                        ? "red"
                        : "green"
                    }
                  >
                    {uncertainVehicles.length}대
                  </Badge>
                </div>

                <div className="cg-info-row">
                  <span>마지막 탐지 시점</span>
                  <strong>
                    {vehicles.length
                      ? formatSec(maxTime)
                      : "-"}
                  </strong>
                </div>
              </section>
            </div>

            {/* 점유 주차면 현황 */}
            <section className="cg-panel cg-section">
              <h2 className="cg-panel-title">
                점유 차량 상세 카드
              </h2>

              <p className="cg-panel-desc">
                차량이 주차 완료된 것으로 확인된 주차면입니다.
              </p>

              <div className="cg-parking-grid">
                {occupiedSpaces.map((spaceId) => {
                  const occupants = parkedVehicles.filter(
                    (v) =>
                      v.parking_space_ids?.includes(spaceId)
                  );

                  const vehicle = occupants[0];

                  return (
                    <button
                      key={spaceId}
                      className={`cg-parking-space ${
                        occupants.some(
                          (v) => v.vehicle_id === selectedId
                        )
                          ? "active"
                          : ""
                      }`}
                      onClick={() =>
                        setSelectedId(vehicle.vehicle_id)
                      }
                    >
                      <div className="cg-space-top">
                        <span className="cg-space-id">
                          {spaceId}
                        </span>

                        <Badge type="green">점유 중</Badge>
                      </div>

                      {/* 자동차 아이콘 */}
                      <svg
                        className="cg-car-icon"
                        width="62"
                        height="79"
                        viewBox="0 0 60 90"
                        fill="none"
                      >
                        <rect
                          x="4"
                          y="15"
                          width="8"
                          height="17"
                          rx="3"
                          fill="#334155"
                        />
                        <rect
                          x="48"
                          y="15"
                          width="8"
                          height="17"
                          rx="3"
                          fill="#334155"
                        />
                        <rect
                          x="4"
                          y="59"
                          width="8"
                          height="17"
                          rx="3"
                          fill="#334155"
                        />
                        <rect
                          x="48"
                          y="59"
                          width="8"
                          height="17"
                          rx="3"
                          fill="#334155"
                        />
                        <rect
                          x="9"
                          y="3"
                          width="42"
                          height="84"
                          rx="17"
                          fill="currentColor"
                        />
                        <path
                          d="M17 26 L21 15 H39 L43 26 Z"
                          fill="#d1fae5"
                        />
                        <rect
                          x="17"
                          y="31"
                          width="26"
                          height="30"
                          rx="5"
                          fill="#059669"
                        />
                        <path
                          d="M17 65 H43 L39 75 H21 Z"
                          fill="#d1fae5"
                        />
                      </svg>

                      <div
                        className="cg-plate"
                        style={{ textAlign: "center" }}
                      >
                        {occupants
                          .map((v) => v.plate ?? "미매핑")
                          .join(", ")}
                      </div>

                      <div
                        className="cg-muted"
                        style={{
                          textAlign: "center",
                          marginTop: 7,
                        }}
                      >
                        Vehicle ID{" "}
                        {occupants
                          .map((v) => v.vehicle_id)
                          .join(", ")}
                      </div>

                      <div
                        className="cg-muted"
                        style={{
                          textAlign: "center",
                          marginTop: 4,
                        }}
                      >
                        정지 {formatSec(vehicle.stationary_sec)}
                      </div>

                      {occupants.length > 1 && (
                        <div
                          style={{
                            textAlign: "center",
                            marginTop: 8,
                          }}
                        >
                          <Badge type="red">중복 점유</Badge>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {occupiedSpaces.length === 0 && (
                <div className="cg-empty">
                  확인된 점유 주차면이 없습니다.
                </div>
              )}

              <p
                className="cg-muted"
                style={{ marginBottom: 0 }}
              >
                ※ JSON으로 확인된 주차 차량의 상세 목록입니다.
              </p>
            </section>

            {/* 차량 추적 상세 테이블 */}
            <section className="cg-panel cg-section">
              <div className="cg-table-header">
                <div>
                  <h2 className="cg-panel-title">
                    차량 추적 및 번호판 매핑
                  </h2>

                  <p
                    className="cg-muted"
                    style={{ marginBottom: 0 }}
                  >
                    ByteTrack 추적 및 차량별 주차 상태
                  </p>
                </div>

                <select
                  className="cg-select"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="ALL">전체 차량</option>
                  <option value="PARKED">주차 완료</option>
                  <option value="NOT_PARKED">미주차</option>
                  <option value="MATCHED">매핑 완료</option>
                  <option value="UNMATCHED">미매핑</option>
                </select>
              </div>

              <div className="cg-table-wrapper">
                <table className="cg-table">
                  <thead>
                    <tr>
                      <th>등장 순서</th>
                      <th>Vehicle ID</th>
                      <th>Track ID</th>
                      <th>차량 번호판</th>
                      <th>매핑 상태</th>
                      <th>주차 상태</th>
                      <th>주차면</th>
                      <th>정지시간</th>
                      <th>추적 상태</th>
                    </tr>
                  </thead>

                  <tbody>
                    {filteredVehicles.map((v) => (
                      <tr
                        key={v.vehicle_id}
                        className={`cg-clickable ${
                          selectedId === v.vehicle_id
                            ? "cg-selected"
                            : ""
                        }`}
                        onClick={() =>
                          setSelectedId(v.vehicle_id)
                        }
                      >
                        <td>{v.entry_order ?? "-"}</td>

                        <td>
                          <strong>#{v.vehicle_id}</strong>
                        </td>

                        <td>{v.track_id ?? "-"}</td>

                        <td>
                          <strong>
                            {v.plate ?? "미매핑"}
                          </strong>
                        </td>

                        <td>
                          <Badge
                            type={
                              v.match_status === "MATCHED"
                                ? "blue"
                                : "gray"
                            }
                          >
                            {v.match_status === "MATCHED"
                              ? "매핑 완료"
                              : "미매핑"}
                          </Badge>
                        </td>

                        <td>
                          <Badge
                            type={
                              v.parking_status === "PARKED"
                                ? "green"
                                : v.parking_status === "NOT_PARKED"
                                ? "orange"
                                : "gray"
                            }
                          >
                            {v.parking_status === "PARKED"
                              ? "주차 완료"
                              : v.parking_status === "NOT_PARKED"
                              ? "미주차"
                              : "확인 대기"}
                          </Badge>
                        </td>

                        <td>
                          {v.parking_space_ids?.join(", ") ||
                            "-"}
                        </td>

                        <td>{formatSec(v.stationary_sec)}</td>

                        <td>
                          <Badge
                            type={
                              v.tracking_status === "RECOVERED"
                                ? "blue"
                                : v.tracking_status === "TRACKED"
                                ? "green"
                                : v.tracking_status === "LOST"
                                ? "red"
                                : "gray"
                            }
                          >
                            {getTrackingLabel(
                              v.tracking_status
                            )}
                          </Badge>
                        </td>
                      </tr>
                    ))}

                    {filteredVehicles.length === 0 && (
                      <tr>
                        <td
                          colSpan={9}
                          style={{
                            textAlign: "center",
                            color: "#94a3b8",
                            padding: 30,
                          }}
                        >
                          표시할 차량 정보가 없습니다.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 선택한 차량 상세 정보 */}
            {selectedVehicle && (
              <section className="cg-panel cg-section">
                <div className="cg-table-header">
                  <div>
                    <h2 className="cg-panel-title">
                      차량 상세 정보 · #
                      {selectedVehicle.vehicle_id}
                    </h2>

                    <p
                      className="cg-muted"
                      style={{ marginBottom: 0 }}
                    >
                      {selectedVehicle.plate ?? "번호판 미매핑"}
                      {" · "}
                      {selectedVehicle.parking_result ??
                        "주차 상태 확인 중"}
                    </p>
                  </div>

                  <button
                    className="cg-button"
                    onClick={() => setSelectedId(null)}
                  >
                    닫기 ×
                  </button>
                </div>

                <div className="cg-detail-grid">
                  {[
                    [
                      "Vehicle ID",
                      selectedVehicle.vehicle_id,
                    ],
                    [
                      "Track ID",
                      selectedVehicle.track_id,
                    ],
                    [
                      "전체 추적 ID",
                      selectedVehicle.track_ids?.join(", "),
                    ],
                    [
                      "차량 번호판",
                      selectedVehicle.plate,
                    ],
                    [
                      "내부 등장 순서",
                      selectedVehicle.entry_order,
                    ],
                    [
                      "OCR 등장 순서",
                      selectedVehicle.scan_order,
                    ],
                    [
                      "최초 탐지 프레임",
                      selectedVehicle.first_frame,
                    ],
                    [
                      "마지막 탐지 프레임",
                      selectedVehicle.last_frame,
                    ],
                    [
                      "최초 탐지 시각",
                      formatSec(selectedVehicle.first_seen_sec),
                    ],
                    [
                      "마지막 탐지 시각",
                      formatSec(selectedVehicle.last_seen_sec),
                    ],
                    [
                      "주차면 ID",
                      selectedVehicle.parking_space_ids?.join(
                        ", "
                      ),
                    ],
                    [
                      "정지시간",
                      formatSec(selectedVehicle.stationary_sec),
                    ],
                    [
                      "추적 상태",
                      getTrackingLabel(
                        selectedVehicle.tracking_status
                      ),
                    ],
                    [
                      "매핑 상태",
                      selectedVehicle.match_status,
                    ],
                    [
                      "차량 식별 상태",
                      selectedVehicle.identity_uncertain
                        ? "불확실"
                        : "불확실성 없음",
                    ],
                    [
                      "추적 유실 횟수",
                      `${selectedVehicle.tracking_gaps?.length ?? 0}회`,
                    ],
                    [
                      "동일 차량 후보 ID",
                      selectedVehicle.possible_vehicle_ids?.join(
                        ", "
                      ),
                    ],
                    [
                      "최종 주차 결과",
                      selectedVehicle.parking_result,
                    ],
                  ].map(([label, value]) => (
                    <div className="cg-detail-item" key={label}>
                      <div className="cg-detail-label">
                        {label}
                      </div>

                      <div className="cg-detail-value">
                        {value === null ||
                        value === undefined ||
                        value === ""
                          ? "-"
                          : value}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="cg-divider" />

                <h3 className="cg-panel-title">
                  마지막 바운딩 박스 좌표
                </h3>

                <div
                  className="cg-detail-grid"
                  style={{ marginTop: 15 }}
                >
                  {["X1", "Y1", "X2", "Y2"].map(
                    (label, index) => (
                      <div
                        className="cg-detail-item"
                        key={label}
                      >
                        <div className="cg-detail-label">
                          {label}
                        </div>

                        <div className="cg-detail-value">
                          {Number.isFinite(
                            selectedVehicle.last_box?.[index]
                          )
                            ? selectedVehicle.last_box[
                                index
                              ].toFixed(2)
                            : "-"}
                        </div>
                      </div>
                    )
                  )}
                </div>

                <div className="cg-divider" />

                <h3 className="cg-panel-title">
                  추적 유실 및 복구 기록
                </h3>

                <div
                  className="cg-table-wrapper"
                  style={{ marginTop: 15 }}
                >
                  <table className="cg-table">
                    <thead>
                      <tr>
                        <th>마지막 탐지 시각</th>
                        <th>유실 시간</th>
                        <th>복구 여부</th>
                        <th>허용 시간 초과</th>
                      </tr>
                    </thead>

                    <tbody>
                      {(
                        selectedVehicle.tracking_gaps ?? []
                      ).map((gap, index) => (
                        <tr key={index}>
                          <td>
                            {formatSec(gap.last_seen_sec)}
                          </td>

                          <td>
                            {formatSec(gap.duration_sec)}
                          </td>

                          <td>
                            <Badge
                              type={
                                gap.recovered ? "green" : "red"
                              }
                            >
                              {gap.recovered
                                ? "복구 완료"
                                : "미복구"}
                            </Badge>
                          </td>

                          <td>
                            <Badge
                              type={
                                gap.exceeded_grace
                                  ? "orange"
                                  : "gray"
                              }
                            >
                              {gap.exceeded_grace
                                ? "초과"
                                : "정상 범위"}
                            </Badge>
                          </td>
                        </tr>
                      ))}

                      {!selectedVehicle.tracking_gaps?.length && (
                        <tr>
                          <td
                            colSpan={4}
                            style={{
                              textAlign: "center",
                              color: "#94a3b8",
                            }}
                          >
                            추적 유실 기록이 없습니다.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* 차량 추적 타임라인 */}
            <section className="cg-panel cg-section">
              <h2 className="cg-panel-title">
                차량 추적 타임라인
              </h2>

              <p className="cg-panel-desc">
                영상 시간에 따른 차량 등장 및 추적 구간을
                표시합니다.
              </p>

              <div className="cg-timeline-axis">
                {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
                  <span key={ratio}>
                    {(maxTime * ratio).toFixed(1)}s
                  </span>
                ))}
              </div>

              {vehicles.map((v) => {
                const start = v.first_seen_sec ?? 0;
                const end = v.last_seen_sec ?? start;
                const left = (start / maxTime) * 100;

                const width = Math.max(
                  0,
                  ((end - start) / maxTime) * 100
                );

                return (
                  <div
                    key={v.vehicle_id}
                    className="cg-timeline-row"
                  >
                    <div className="cg-timeline-label">
                      {v.plate ?? `ID ${v.vehicle_id}`}
                    </div>

                    <div className="cg-timeline-track">
                      <div
                        className="cg-timeline-bar"
                        title={`${formatSec(start)} ~ ${formatSec(
                          end
                        )}`}
                        style={{
                          left: `${left}%`,
                          width: `${width}%`,
                          background: getVehicleColor(v),
                          cursor: "pointer",
                        }}
                        onClick={() =>
                          setSelectedId(v.vehicle_id)
                        }
                      >
                        {(end - start).toFixed(2)}s
                      </div>

                      {(v.tracking_gaps ?? []).map(
                        (gap, index) => (
                          <div
                            key={index}
                            className="cg-gap-marker"
                            title={`추적 유실 ${formatSec(
                              gap.duration_sec
                            )}`}
                            style={{
                              left: `${
                                ((gap.last_seen_sec ?? 0) /
                                  maxTime) *
                                100
                              }%`,
                              width: `${
                                ((gap.duration_sec ?? 0) /
                                  maxTime) *
                                100
                              }%`,
                            }}
                          />
                        )
                      )}
                    </div>
                  </div>
                );
              })}

              {vehicles.length === 0 && (
                <div className="cg-muted">
                  추적 데이터가 없습니다.
                </div>
              )}

              <div className="cg-legend">
                <div className="cg-legend-item">
                  <span
                    className="cg-legend-dot"
                    style={{ background: "#10b981" }}
                  />
                  주차 완료 차량
                </div>

                <div className="cg-legend-item">
                  <span
                    className="cg-legend-dot"
                    style={{ background: "#f59e0b" }}
                  />
                  미주차 차량
                </div>

                <div className="cg-legend-item">
                  <span
                    className="cg-legend-dot"
                    style={{ background: "#ef4444" }}
                  />
                  추적 유실 구간
                </div>
              </div>
            </section>

            {/* OCR 번호판 인식 결과 */}
            <section className="cg-panel cg-section">
              <h2 className="cg-panel-title">
                입구 번호판 OCR 인식 결과
              </h2>

              <p className="cg-panel-desc">
                입구 카메라에서 인식된 차량 번호판 및 OCR
                투표 결과입니다.
              </p>

              <div className="cg-table-wrapper">
                <table className="cg-table">
                  <thead>
                    <tr>
                      <th>등장 순서</th>
                      <th>최종 번호판</th>
                      <th>OCR 후보</th>
                      <th>인식 상태</th>
                      <th>투표 횟수</th>
                      <th>읽은 프레임</th>
                      <th>최초 등장</th>
                      <th>최종 인식</th>
                    </tr>
                  </thead>

                  <tbody>
                    {scanVehicles.map((v) => (
                      <tr key={v.order}>
                        <td>{v.order}</td>

                        <td>
                          <span
                            style={{
                              border: "1px solid #cbd5e1",
                              borderRadius: 5,
                              background: "#f8fafc",
                              padding: "7px 12px",
                              fontWeight: 800,
                              letterSpacing: 1,
                            }}
                          >
                            {v.plate ?? "-"}
                          </span>
                        </td>

                        <td>{v.ocr_candidate ?? "-"}</td>

                        <td>
                          <Badge
                            type={
                              v.ocr_status === "OK"
                                ? "green"
                                : "red"
                            }
                          >
                            {v.ocr_status === "OK"
                              ? "인식 성공"
                              : v.ocr_status ?? "확인 불가"}
                          </Badge>
                        </td>

                        <td>
                          {v.votes ?? 0}회
                        </td>

                        <td>
                          {v.frames_read ?? 0} Frame
                        </td>

                        <td>
                          {formatSec(v.first_seen_sec)}
                        </td>

                        <td>
                          {formatSec(v.last_read_sec)}
                        </td>
                      </tr>
                    ))}

                    {scanVehicles.length === 0 && (
                      <tr>
                        <td
                          colSpan={8}
                          style={{
                            textAlign: "center",
                            color: "#94a3b8",
                          }}
                        >
                          OCR 인식 데이터가 없습니다.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* FIFO 번호판 매핑 구조 */}
            <div className="cg-grid">
              <section className="cg-panel">
                <h2 className="cg-panel-title">
                  번호판 FIFO 매핑 결과
                </h2>

                <p className="cg-panel-desc">
                  입구에서 인식한 번호판과 내부 차량의 등장
                  순서를 연결한 결과입니다.
                </p>

                <div className="cg-table-wrapper">
                  <table className="cg-table">
                    <thead>
                      <tr>
                        <th>등장 순서</th>
                        <th>Vehicle ID</th>
                        <th>번호판</th>
                        <th>상태</th>
                      </tr>
                    </thead>

                    <tbody>
                      {Object.entries(
                        data.parking.matches ?? {}
                      )
                        .sort(
                          ([a], [b]) => Number(a) - Number(b)
                        )
                        .map(([order, plate]) => {
                          const vehicle = vehicles.find(
                            (v) =>
                              String(v.entry_order) === order
                          );

                          const matched =
                            plate !== "unmatched" &&
                            plate !== null &&
                            plate !== "";

                          return (
                            <tr key={order}>
                              <td>{order}</td>

                              <td>
                                {vehicle?.vehicle_id ?? "-"}
                              </td>

                              <td>
                                <strong>
                                  {matched ? plate : "미매핑"}
                                </strong>
                              </td>

                              <td>
                                <Badge
                                  type={
                                    matched ? "green" : "gray"
                                  }
                                >
                                  {matched
                                    ? "MATCHED"
                                    : "UNMATCHED"}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}

                      {!Object.keys(
                        data.parking.matches ?? {}
                      ).length && (
                        <tr>
                          <td
                            colSpan={4}
                            style={{
                              textAlign: "center",
                              color: "#94a3b8",
                            }}
                          >
                            매핑 결과가 없습니다.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* 남은 번호판 대기열 */}
              <section className="cg-panel">
                <h2 className="cg-panel-title">
                  번호판 매핑 대기열
                </h2>

                <p className="cg-panel-desc">
                  내부 차량과 아직 연결되지 않은 번호판입니다.
                </p>

                {Object.keys(remainingPlates).length === 0 ? (
                  <div className="cg-empty">
                    <div
                      className="cg-empty-icon"
                      style={{
                        color: "#059669",
                        background: "#dcfce7",
                      }}
                    >
                      ✓
                    </div>

                    <strong style={{ color: "#334155" }}>
                      대기 중인 번호판이 없습니다.
                    </strong>

                    <span className="cg-muted">
                      현재 FIFO 번호판 대기열이 비어 있습니다.
                    </span>
                  </div>
                ) : (
                  Object.entries(remainingPlates)
                    .sort(
                      ([a], [b]) => Number(a) - Number(b)
                    )
                    .map(([order, plate]) => (
                      <div
                        className="cg-detail-item"
                        key={order}
                        style={{ marginBottom: 10 }}
                      >
                        <div className="cg-space-top">
                          <div>
                            <div className="cg-detail-label">
                              Scan Order {order}
                            </div>

                            <div className="cg-plate">
                              {plate}
                            </div>
                          </div>

                          <Badge type="orange">
                            매핑 대기
                          </Badge>
                        </div>
                      </div>
                    ))
                )}
              </section>
            </div>

            <footer className="cg-footer">
              ChaGok © AI Parking Management System
              <br />
              Vehicle Detection · ByteTrack · OCR · FIFO Matching
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
