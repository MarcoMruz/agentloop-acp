import { vi } from 'vitest';

// Mock the fs module before any tests run
vi.mock('node:fs', () => {
  const mockFunctions = {
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
    statSync: vi.fn(),
    accessSync: vi.fn(),
    constants: {
      R_OK: 4,
      F_OK: 0
    }
  };
  return {
    default: mockFunctions,
    ...mockFunctions  // Also export as named exports for compatibility
  };
});