  export class AudioRecorder {
    private mediaRecorder?: MediaRecorder;
    private chunks: Blob[] = [];
    private stream?: MediaStream;

    async start(): Promise<void> {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.chunks = [];
      this.mediaRecorder = new MediaRecorder(this.stream, { mimeType: 'audio/webm' });
      this.mediaRecorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
      this.mediaRecorder.start();
    }

    async stop(): Promise<string> {
      if (!this.mediaRecorder) return '';
      await new Promise<void>(res => {
        this.mediaRecorder!.onstop = () => res();
        this.mediaRecorder!.stop();
      });
      this.stream?.getTracks().forEach(t => t.stop());
      const blob = new Blob(this.chunks, { type: 'audio/webm' });
      const b64 = await blobToBase64(blob);
      return b64;
    }
  }

  function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(',')[1]); // solo base64
      reader.readAsDataURL(blob);
    });
  }
