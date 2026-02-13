import axios from 'axios';
import logger from '../utils/logger';

interface InventoryItem {
  menuItemId: string;
  quantity: number;
  variationId?: string;
}

interface AvailabilityResponse {
  available: boolean;
  unavailableItems: string[];
}

interface ReserveResponse {
  success: boolean;
  reservationId?: string;
}

interface ReleaseResponse {
  success: boolean;
}

class InventoryService {
  private baseUrl: string;

  constructor() {
    this.baseUrl = process.env.INVENTORY_SERVICE_URL || 'http://inventory-service:3000';
  }

  async checkAvailability(storeId: string, items: InventoryItem[]): Promise<AvailabilityResponse> {
    try {
      const response = await axios.post<AvailabilityResponse>(
        `${this.baseUrl}/api/v1/inventory/check`,
        {
          storeId,
          items: items.map((item) => ({
            menuItemId: item.menuItemId,
            quantity: item.quantity,
            variationId: item.variationId,
          })),
        }
      );

      return response.data;
    } catch (error) {
      logger.error('Failed to check inventory availability:', error);
      // Fail open - allow order if inventory service is down
      return { available: true, unavailableItems: [] };
    }
  }

  async reserveItems(
    orderId: string,
    storeId: string,
    items: InventoryItem[]
  ): Promise<ReserveResponse | undefined> {
    try {
      const response = await axios.post<ReserveResponse>(
        `${this.baseUrl}/api/v1/inventory/reserve`,
        {
          orderId,
          storeId,
          items,
        }
      );

      return response.data;
    } catch (error) {
      logger.error('Failed to reserve inventory:', error);
      // Log but don't fail the order
      return undefined;
    }
  }

  async releaseItems(orderId: string): Promise<ReleaseResponse | undefined> {
    try {
      const response = await axios.post<ReleaseResponse>(
        `${this.baseUrl}/api/v1/inventory/release`,
        {
          orderId,
        }
      );

      return response.data;
    } catch (error) {
      logger.error('Failed to release inventory:', error);
      return undefined;
    }
  }
}

export default new InventoryService();
