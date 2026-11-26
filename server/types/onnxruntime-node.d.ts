declare module 'onnxruntime-node' {
  export const InferenceSession: {
    create(path: string): Promise<{
      inputNames: string[]
      outputNames: string[]
      run(feeds: Record<string, unknown>): Promise<Record<string, { dims: number[]; data: Float32Array | BigInt64Array }>>
    }>
  }
  export const env: { versions?: { ort?: string }; [key: string]: unknown }
  export class Tensor {
    constructor(type: string, data: Float32Array | BigInt64Array, dims: number[])
  }
}
