import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { Observable, throwError } from 'rxjs';
import { map, catchError } from 'rxjs/operators';

interface PredictResponse {
  prediction?: string;
  error?: string;
}

@Injectable({ providedIn: 'root' })
export class ClassifierService {
  private readonly url = `${environment.BACKEND_GCP_URL.replace(/\/+$/, '')}/predict`; // http://127.0.0.1:5000/predict

  constructor(private http: HttpClient) {}

  /** Enviar un File (de <input type="file">) */
  predictFromFile(file: File): Observable<string> {
    const form = new FormData();
    form.append('file', file, file.name);
    const headers = new HttpHeaders({ Accept: 'application/json' });

    return this.http.post<PredictResponse>(this.url, form, { headers }).pipe(
      map((res) => {
        if (res?.prediction) return res.prediction;
        throw new Error(res?.error || 'Respuesta inválida del backend');
      }),
      catchError((err) => throwError(() => new Error(err?.error?.error || err.message || 'Error desconocido')))
    );
  }

  /** Si tu imagen es dataURL (base64), conviértela y envía */
  predictFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Observable<string> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.predictFromFile(file);
  }

  /** dataURL -> File */
  private dataUrlToFile(dataUrl: string, filename: string): File {
    const [header, b64] = dataUrl.split(',');
    const mime = (header.match(/data:(.*?);base64/) || [])[1] || 'image/jpeg';
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new File([u8], filename, { type: mime });
  }
}
