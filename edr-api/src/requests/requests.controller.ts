import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { RequestsService } from './requests.service';
import { CreateRequestDto } from './dto/create-request.dto';

@Controller('requests')
export class RequestsController {

    constructor(private readonly requestService: RequestsService) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    createRequest(@Body() dto: CreateRequestDto) {
        return this.requestService.createRequest(dto);
    }

    @Get(':requestId')
    getRequestById(@Param('requestId') requestId: string) {
        return this.requestService.getRequestById(requestId);
    }

    @Get(':requestId/result')
    getRequestResult(@Param('requestId') requestId: string) {
        const request = this.requestService.getRequestResult(requestId);
        return request.result;
    }
}
