export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string;
}

export interface Warehouse {
  id: string;
  name: string;
  location: string;
}

export interface Stock {
  productId: string;
  warehouseId: string;
  totalUnits: number;
  reservedUnits: number;
}

export interface StockWithDetails extends Stock {
  warehouseName: string;
  warehouseLocation: string;
  availableUnits: number;
}

export interface ProductWithStocks extends Product {
  stocks: StockWithDetails[];
}

export type ReservationStatus = 'pending' | 'confirmed' | 'released';

export interface Reservation {
  id: string;
  productId: string;
  warehouseId: string;
  units: number;
  status: ReservationStatus;
  expiresAt: number; // millisecond timestamp
  createdAt: number; // millisecond timestamp
  idempotencyKey?: string;
}

export interface ServerLog {
  id: string;
  timestamp: number;
  type: 'info' | 'success' | 'warn' | 'error';
  message: string;
  requestId?: string;
  idempotencyKey?: string;
}

export interface SystemStatus {
  activeReservationsCount: number;
  totalProductsCount: number;
  totalWarehousesCount: number;
}
